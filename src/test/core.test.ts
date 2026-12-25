import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { backUp, listBackups, restoreBackup } from "../core/backup.js";
import { DEFAULTS, parseCard, formatCard } from "../core/card.js";
import { diffWords } from "../core/diff.js";
import { addMissingLists, addSection, ConflictError, createCard, createMissingCard, createWorldCard, type InsideTo, moveCard, removeCard, removeSection, saveCard, sections } from "../core/edit.js";
import { build } from "../core/export.js";
import { importJson } from "../core/import.js";
import { lint } from "../core/lint.js";
import { buildSillyTavern } from "../core/sillytavern.js";
import { closest } from "../core/similar.js";
import { addHeadings, headingsFor } from "../core/sections.js";
import { simulate } from "../core/sim.js";
import { emptyTrash, listTrash, restoreCard } from "../core/trash.js";
import { acceptGone, idProblems } from "../core/ids.js";
import { hash, Universe } from "../core/universe.js";
import { upgrade } from "../core/upgrade.js";

const DEMO = fileURLToPath(new URL("../../demo", import.meta.url));
const ODILE = "characters/odile-marsh.md";
const HARBOR = "locations/harbor.md", BELL = "locations/harbor/drowned-bell.md", LOFT = "locations/harbor/net-loft.md";
let dir: string, u: Universe;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "lore-test-"));
  for (const f of ["world", "world.yaml"]) cpSync(join(DEMO, f), join(dir, f), { recursive: true });
  u = new Universe(dir);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const exported = () => JSON.parse(build(u).json!) as Record<string, any>[];
const move = (rel: string, to: string) => moveCard(u, rel, hash(u.read(rel)), to).path;
/** What JanitorAI does on upload: entries without an id get one. */
const uploaded = (): Record<string, any>[] => exported().map((e, i) => ({ id: `id-${i + 1}`, ...e }));
const replace = (rel: string, from: string, to: string) => {
  const text = u.read(rel);
  assert.ok(text.includes(from));
  writeFileSync(u.file(rel), text.replace(from, to));
};

test("the demo has no error and no warning", () => {
  assert.deepEqual(lint(u.loadAll(), u.config()), []);
});

test("import of an export into an empty universe, then build, gives the same JSON", () => {
  const data = uploaded().map((e) => ({ ...e, probability: 80, keysecondary: ["yes", "12:30"], keysecondaryRaw: "yes, 12:30", selectiveLogic: 3 }));
  const other = new Universe(join(dir, "other"));
  assert.equal(importJson(other, data).created, data.length);
  assert.deepEqual(JSON.parse(build(other).json!), data.map((e) => Object.fromEntries(Object.entries(e).sort(([a], [b]) => (a < b ? -1 : 1)))));
});

test("build lists what is inside a card, by type then rank, and skips cards without a text", () => {
  const entries = exported(), textOf = (name: string) => entries.find((e) => e.name === name)!.content as string;
  assert.equal(entries.length, 8);
  assert.match(textOf("Harbor"), /\n\nLocations:\n- The Drowned Bell: .*\n- Net loft: .*$/);
  assert.match(textOf("Ferry Guild"), /\n\nCharacters:\n- Ines Corran: .*\nLocations:\n- Ticket booth: .*$/);
  assert.match(textOf("Ines Corran"), /\n\nItems:\n- Cargo ledger: .*$/);
  assert.deepEqual(entries.map((e) => e.tags[0]), ["character", "character", "location", "location", "location", "world", "faction", "character"]);
});

test("with a single type, the line above the list is its heading", () => {
  const listed = (body: string) => {
    saveCard(u, HARBOR, hash(u.read(HARBOR)), { fields: {}, body });
    return exported().find((e) => e.name === "Harbor")!.content.replace(/: .*/g, "");
  };
  assert.equal(listed("Shops:\n{{children}}\nEnd."), "Shops:\n- The Drowned Bell\n- Net loft\nEnd.");
  createCard(u, { name: "Gulls", to: HARBOR, type: "factions" });
  assert.equal(listed("Shops:\n{{children}}"), "Shops:\nLocations:\n- The Drowned Bell\n- Net loft\nFactions:\n- Gulls");
});

test("a list of one type, in any card", () => {
  const guild = "factions/ferry-guild.md", write = (rel: string, body: string) => saveCard(u, rel, hash(u.read(rel)), { fields: {}, body });
  const listed = (name: string) => exported().find((e) => e.name === name)!.content.replace(/(- [^:\n]*):.*/g, "$1").trim();
  write(guild, "Staff:\n{{children:character}}\n\nWhere: {{ children : Locations }}\n\n{{children:item}}");
  assert.equal(listed("Ferry Guild"), "Staff:\n- Ines Corran\n\nWhere: - Ticket booth");
  write(guild, "{{children:location}}\n{{children:character}}");
  assert.equal(listed("Ferry Guild"), "Locations:\n- Ticket booth\nCharacters:\n- Ines Corran");
  write(guild, "Only {{children:item}}"); // nothing is added: the choice is made
  assert.equal(cardNamed("Ferry Guild").body, "Only {{children:item}}");

  write("_index.md", "All.\n\n{{children}}");
  createCard(u, { name: "Loose", to: "_inbox" });
  assert.equal(listed("Saltmere"), "All.\n\nCharacters:\n- Bram Tillery\n- Odile Marsh\nLocations:\n- Harbor\n- Cliff-top\nFactions:\n- Ferry Guild");
});

test("the token limit counts the lists", () => {
  const warned = () => lint(u.loadAll(), u.config()).filter((p) => p.path === HARBOR && /tokens/.test(p.message)).length;
  assert.equal(warned(), 0);
  saveCard(u, LOFT, hash(u.read(LOFT)), { fields: { summary: "long ".repeat(300) } });
  assert.equal(warned(), 1);
});

test("checks report a list of an unknown type", () => {
  const messages = (body: string) => {
    saveCard(u, HARBOR, hash(u.read(HARBOR)), { fields: {}, body });
    return lint(u.loadAll(), u.config()).filter((p) => p.path === HARBOR).map((p) => p.message).join();
  };
  assert.match(messages("{{children:charcter}}"), /unknown type.*Did you mean \{\{children:character\}\}/);
  assert.match(messages("{{children:}}"), /unknown type/);
  assert.match(messages("{{childen}} {{children}}"), /\{\{childen\}\} is not a list/);
  assert.equal(messages("{{children:Items}} {{children:lore}}"), "");
  imported("Dream", ["Sea Omen"]);
  assert.equal(messages("{{children:sea omen}}"), "");
});

test("importing again keeps the lists of one type", () => {
  const guild = "factions/ferry-guild.md", body = "Old.\n\n{{children:location}}\n\n{{children:character}}\n\nItems:\n{{children:item}}";
  saveCard(u, guild, hash(u.read(guild)), { fields: {}, body });
  importJson(u, uploaded());
  const data = exported();
  online(data, "Ferry Guild", (e) => { e.content = e.content.replace("Old.", "New."); });
  assert.deepEqual(importJson(u, data).conflicts, []);
  assert.equal(cardNamed("Ferry Guild").body, body.replace("Old.", "New."));
});

test("a backup is a complete world, and does not contain the other backups", () => {
  importJson(u, uploaded());
  removeCard(u, ODILE, hash(u.read(ODILE)));
  const before = u.paths().map((p) => u.read(p)), first = backUp(u), second = backUp(u);
  assert.match(first, /\.backup[\\/]\d{4}-\d\d-\d\d_\d\d-\d\d-\d\d$/);
  assert.notEqual(first, second);
  assert.deepEqual(readdirSync(second).sort(), [".trash", "dist", "world", "world.yaml"]);
  writeFileSync(u.file(BELL), "changed");
  const copy = new Universe(second);
  assert.deepEqual([copy.paths().map((p) => copy.read(p)), listTrash(copy).length], [before, 1]);
});

test("restoring a backup, after a copy of the current world", () => {
  importJson(u, uploaded());
  const files = () => [u.paths(), u.paths().map((p) => u.read(p)), listTrash(u).map((t) => t.path), readFileSync(u.sync, "utf8")];
  const old = files();
  backUp(u);
  const [first] = listBackups(u);
  assert.ok(Math.abs(first!.madeAt - Date.now()) < 60_000);
  assert.equal(first!.cards, u.paths().length);
  removeCard(u, ODILE, hash(u.read(ODILE)));
  createCard(u, { name: "Gulls", to: "events" });
  build(u, true);
  const recent = files(), before = restoreBackup(u, first!.name);
  assert.deepEqual(files(), old);
  assert.ok(!existsSync(u.file("events")) && !existsSync(join(dir, ".restoring")));
  assert.deepEqual(listBackups(u).map((b) => b.name), [basename(before), first!.name]);
  restoreBackup(u, basename(before)); // and back
  assert.deepEqual(files(), recent);

  for (const [name, file] of [["2026-01-02_03-04-05.partial", "world.yaml"], ["2026-01-02_03-04-06", "notes.txt"]] as const) {
    mkdirSync(join(dir, ".backup", name, "world"), { recursive: true });
    writeFileSync(join(dir, ".backup", name, file), "name: x\n");
  }
  assert.equal(listBackups(u).length, 3);
  for (const name of ["../world", "", "2026-01-02_03-04-06"]) assert.throws(() => restoreBackup(u, name), /no longer there/);
});

test("a backup from the first layout can be restored, then is converted", () => {
  const name = "2026-01-02T03-04-05-678Z", copy = join(dir, ".backup", name);
  mkdirSync(join(copy, "world", "areas", "north", "poi"), { recursive: true });
  writeFileSync(join(copy, "world.yaml"), "name: Isle\n");
  writeFileSync(join(copy, "world", "areas", "north", "_index.md"), "---\nname: North\nkeys: [north]\n---\nCold.\n\n{{pois}}\n");
  writeFileSync(join(copy, "world", "areas", "north", "poi", "mill.md"), "---\nname: Mill\n---\n");
  assert.equal(listBackups(u)[0]!.madeAt, Date.parse("2026-01-02T03:04:05.678Z"));
  restoreBackup(u, name);
  assert.ok(upgrade(u));
  assert.deepEqual(u.paths(), ["locations/north.md", "locations/north/mill.md"]);
  assert.ok(existsSync(join(copy, "world", "areas", "north", "poi", "mill.md")));
});

test("a world card from layout 2 keeps its export", () => {
  const settings = readFileSync(u.settings, "utf8"), before = exported();
  importJson(u, uploaded());
  replace("_index.md", "{{children:location}}", "{{children}}");
  writeFileSync(u.settings, settings.replace("layout: 3", "layout: 2"));
  writeFileSync(u.sync, readFileSync(u.sync, "utf8").replaceAll("{{children:location}}", "{{children}}"));
  const harbor = u.read(HARBOR);
  imported("Zone", ["areas"]); // not the folder of the first layout
  assert.ok(existsSync(join(upgrade(u)!, "world", "_index.md")));
  assert.match(u.read("_index.md"), /\{\{children:location\}\}/);
  assert.deepEqual([u.read(HARBOR), cardNamed("Zone").rel], [harbor, "areas/zone.md"]);
  assert.equal(exported().find((e) => e.name === "Saltmere")!.content, before.find((e) => e.name === "Saltmere")!.content);
  const data = exported();
  online(data, "Saltmere", (e) => { e.content = "New. " + e.content; });
  assert.deepEqual(importJson(u, data).conflicts, []);
  assert.match(cardNamed("Saltmere").body, /^New\. [\s\S]*\{\{children:location\}\}$/);
});

test("the world card lists its locations, has the world tag and survives an import", () => {
  const world = exported()[5]!;
  assert.deepEqual([world.name, world.tags], ["Saltmere", ["world"]]);
  assert.match(world.content, /\nLocations:\n- Harbor: Crescent .*\n- Cliff-top: Windswept.*$/);
  importJson(u, uploaded());
  assert.equal(importJson(u, exported()).messages.length, 0);
  assert.match(u.read("_index.md"), /\{\{children:location\}\}/);
  assert.doesNotMatch(u.read("_index.md"), /tags/);
});

test("a universe without a world card has the same export as before", () => {
  const before = exported();
  rmSync(u.file("_index.md"));
  assert.deepEqual(exported().map((e) => [e.name, e.content]), before.filter((e) => e.name !== "Saltmere").map((e) => [e.name, e.content]));
});

test("create: in a section, or inside any card with a type", () => {
  const flats = createCard(u, { name: "Salt Flats", to: "locations" });
  assert.equal(flats, "locations/salt-flats.md");
  assert.equal(cardNamed("Saltmere").rel, "_index.md");
  assert.match(exported().find((e) => e.name === "Saltmere")!.content, /\n- Salt Flats$/);
  const lamp = createCard(u, { name: "Brass lamp", to: ODILE, type: "items" });
  assert.equal(lamp, "characters/odile-marsh/brass-lamp.md");
  assert.deepEqual(cardNamed("Brass lamp").tags, ["item"]);
  assert.match(u.read(ODILE), /\n\n\{\{children\}\}\n$/);
  assert.equal(createCard(u, { name: "Wick", to: lamp, type: "items" }), "characters/odile-marsh/brass-lamp/wick.md");
  assert.throws(() => createWorldCard(u, "Again"), /already exists/);
  assert.throws(() => createCard(u, { name: "x", to: "locations/nope.md" }), /cannot contain/);
  assert.throws(() => createCard(u, { name: "x", to: "_index.md" }), /cannot contain/);
});

test("a card moves with everything inside it, and only a section changes its type", () => {
  const before = exported();
  const guild = "factions/ferry-guild.md", ines = "factions/ferry-guild/ines-corran.md";
  assert.equal(move(HARBOR, ines), "factions/ferry-guild/ines-corran/harbor.md");
  assert.deepEqual(["Harbor", "The Drowned Bell"].map((n) => cardNamed(n).tags), [["location"], ["location"]]);
  assert.equal(cardNamed("The Drowned Bell").rel, "factions/ferry-guild/ines-corran/harbor/drowned-bell.md");
  assert.ok(!existsSync(u.file("locations/harbor")));
  assert.match(exported().find((e) => e.name === "Ines Corran")!.content, /Locations:\n- Harbor: .*\nItems:\n- Cargo/);

  for (const to of [guild, ines, "factions/ferry-guild/ines-corran/harbor/drowned-bell.md"]) assert.throws(() => move(guild, to), /inside itself/);
  assert.throws(() => move("_index.md", "characters"), /cannot be moved/);
  assert.throws(() => move(guild, "_index.md"), /cannot contain/);

  assert.equal(move(guild, ODILE), "characters/odile-marsh/ferry-guild.md");
  assert.deepEqual(["Ferry Guild", "Ines Corran", "Harbor", "Cargo ledger"].map((n) => cardNamed(n).tags[0]), ["faction", "character", "location", "item"]);
  move(cardNamed("Harbor").rel, "locations");
  move(cardNamed("Ferry Guild").rel, "factions");
  saveCard(u, ODILE, hash(u.read(ODILE)), { fields: {}, body: cardNamed("Odile Marsh").body.replace(/\s*\{\{children\}\}/, "") });
  assert.deepEqual(exported(), before);
  assert.doesNotMatch(u.read(HARBOR) + u.read(BELL), /tags/);

  assert.equal(move(ines, "items"), "items/ines-corran.md"); // the section decides
  assert.deepEqual(["Ines Corran", "Cargo ledger"].map((n) => cardNamed(n).tags), [["item"], ["item"]]);
});

test("a name already taken in the new place gets a number, and does not mix what is inside", () => {
  createCard(u, { name: "Harbor", to: "lore" });
  createCard(u, { name: "Tide", to: "lore/harbor.md", type: "events" });
  assert.equal(move("lore/harbor.md", "locations"), "locations/harbor-2.md");
  assert.equal(cardNamed("Tide").rel, "locations/harbor-2/tide.md");
  rmSync(u.file("locations/harbor-2.md")); // by hand
  assert.match(lint(u.loadAll(), u.config()).map((p) => p.message).join(), /locations\/harbor-2\.md is missing/);
  assert.equal(createMissingCard(u, "locations/harbor-2.md"), "locations/harbor-2.md");
  assert.equal(cardNamed("harbor-2").tags[0], "location");
  assert.throws(() => createMissingCard(u, "locations/other.md"), /invalid path/);
});

test("a card with cards inside always has their list, and nothing else changes", () => {
  const before = u.read(HARBOR);
  addMissingLists(u);
  assert.equal(u.read(HARBOR), before);
  saveCard(u, HARBOR, hash(before), { fields: {}, body: "Quays." });
  assert.match(u.read(HARBOR), /\nQuays\.\n\n\{\{children\}\}\n$/);
  saveCard(u, HARBOR, hash(u.read(HARBOR)), { fields: {}, body: "" }); // only a line in the world's list
  assert.doesNotMatch(u.read(HARBOR), /children/);
});

const remove = (rel: string, insideTo?: InsideTo) => removeCard(u, rel, hash(u.read(rel)), insideTo);

test("removing a card removes what is inside or moves it to the inbox", () => {
  createCard(u, { name: "Net loft", to: "_inbox" });
  assert.throws(() => remove(HARBOR), /choose/);
  assert.deepEqual(remove(HARBOR, "inbox").moved, { [BELL]: "_inbox/drowned-bell.md", [LOFT]: "_inbox/net-loft-2.md" });
  assert.deepEqual(cardNamed("The Drowned Bell").tags, ["location"]);
  remove("locations/cliff-top.md", "trash");
  assert.deepEqual(u.paths().filter((p) => p.startsWith("locations/")), []);
  assert.ok(!existsSync(u.file("locations/harbor")) && !existsSync(u.file("locations/cliff-top")));
  assert.deepEqual(remove(ODILE).moved, {});
  remove("factions/ferry-guild.md", "inbox"); // what is deeper stays inside its own card
  assert.equal(cardNamed("Cargo ledger").rel, "_inbox/ines-corran/cargo-ledger.md");
  const draft = move("_inbox/ines-corran.md", "_drafts");
  remove(draft, "inbox");
  assert.equal(cardNamed("Cargo ledger").rel, "_drafts/cargo-ledger.md"); // never published by surprise
});

test("restoring a card brings back what was inside it", () => {
  const before = u.paths(), files = before.map((p) => u.read(p)), guild = "factions/ferry-guild.md";
  remove(guild, "trash");
  const [item] = listTrash(u);
  assert.deepEqual([item!.path, item!.inside, listTrash(u).length], [guild, 3, 4]);
  restoreCard(u, item!.file, true);
  assert.deepEqual([u.paths(), u.paths().map((p) => u.read(p)), listTrash(u)], [before, files, []]);

  remove(guild, "trash");
  createCard(u, { name: "Ferry Guild", to: "factions" });
  assert.equal(restoreCard(u, listTrash(u)[0]!.file, true), "_inbox/ferry-guild.md"); // its place is taken
  assert.deepEqual(["Cargo ledger", "Ines Corran"].map((n) => cardNamed(n).rel), ["_inbox/ferry-guild/ines-corran/cargo-ledger.md", "_inbox/ferry-guild/ines-corran.md"]);
  assert.deepEqual(u.loadAll().find((c) => c.rel === "_inbox/ferry-guild.md")!.tags, ["faction"]);
});

test("trash can: list, restore in place or in the inbox, empty", () => {
  const restore = (path: string) => restoreCard(u, listTrash(u).find((t) => t.path === path)!.file);
  const odile = u.read(ODILE), harbor = HARBOR, bell = BELL;
  remove(ODILE);
  assert.deepEqual(listTrash(u).map((t) => [t.name, t.path, t.kind]), [["Odile Marsh", ODILE, "card"]]);
  assert.ok(Math.abs(listTrash(u)[0]!.removedAt - Date.now()) < 60_000);
  assert.ok(!build(u).json!.includes("lighthouse keeper"));
  assert.equal(restore(ODILE), ODILE);
  assert.equal(u.read(ODILE), odile);
  assert.deepEqual(readdirSync(u.trash), []);

  remove(harbor, "trash");
  assert.equal(restore("locations/harbor/net-loft.md"), "_inbox/net-loft.md"); // the card around it is gone
  assert.equal(restore(harbor), harbor);
  assert.equal(restore(bell), bell);
  remove(ODILE);
  createCard(u, { name: "Odile Marsh", to: "characters" });
  assert.equal(restore(ODILE), "_inbox/odile-marsh.md"); // its place is taken
  const draft = createCard(u, { name: "Tide clock", to: "_drafts" });
  remove(draft);
  createCard(u, { name: "Tide clock", to: "_drafts" });
  assert.equal(restore(draft), "_drafts/tide-clock-2.md"); // never published by surprise
  assert.throws(() => restoreCard(u, "../world/_index.md"), /no longer/);
  remove(bell);
  emptyTrash(u);
  assert.deepEqual([listTrash(u), existsSync(u.trash), existsSync(u.world)], [[], false, true]);
});

test("import asks about the entries whose card is in the trash can", () => {
  importJson(u, uploaded());
  const data = exported(), before = u.paths().length;
  removeCard(u, ODILE, hash(u.read(ODILE)));
  assert.deepEqual(importJson(u, data).trashed.map((t) => t.name), ["Odile Marsh"]);
  online(data, "Odile Marsh", (e) => { e.minMessages = 2; });
  const skipped = importJson(u, data, { skipTrashed: true });
  assert.deepEqual([skipped.trashed, skipped.created, u.paths().length], [[], 0, before - 1]);
  assert.equal(exported().length, data.length - 1);
  restoreCard(u, listTrash(u)[0]!.file);
  online(data, "Odile Marsh", (e) => { e.probability = 5; });
  const r = importJson(u, data);
  assert.deepEqual([r.trashed, r.conflicts, r.created], [[], [], 0]);
  const { probability, minMessages } = cardNamed("Odile Marsh").meta;
  assert.deepEqual([probability, minMessages], [5, 2]); // also what changed while it was in the trash can
  removeCard(u, ODILE, hash(u.read(ODILE)));
  emptyTrash(u);
  assert.equal(importJson(u, data).created, 1); // nothing left to restore: back in the inbox
});

test("drafts are exported as disabled, and are not checked", () => {
  const rel = createCard(u, { name: "Tide clock", to: "_drafts" }), before = exported();
  saveCard(u, rel, hash(u.read(rel)), { fields: { keys: [] }, body: "Unfinished." });
  const after = exported(), r = build(u);
  assert.deepEqual(after.slice(0, -1), before);
  assert.deepEqual([after.at(-1)!.name, after.at(-1)!.enabled, r.count, r.disabled], ["Tide clock", false, 9, 1]);
  assert.deepEqual(lint(u.loadAll(), u.config()), []);
  saveCard(u, rel, hash(u.read(rel)), { fields: { keys: ["tide clock"] } });
  assert.equal(simulate("the tide clock", u.loadAll()).total, 0);
});

test("a card that becomes a draft only changes `enabled`, and is always enabled once published", () => {
  importJson(u, uploaded());
  for (const enabled of [true, false]) {
    saveCard(u, ODILE, hash(u.read(ODILE)), { fields: { enabled } });
    const file = u.read(ODILE).replace("enabled: false\n", ""), before = exported(), draft = move(ODILE, "_drafts");
    const first = importJson(u, before); // the draft was not exported yet: nothing to ask
    assert.deepEqual([first.errors, first.conflicts, first.updated, first.created], [[], [], 0, 0]);
    const off = exported();
    assert.deepEqual(off, before.map((e) => (e.name === "Odile Marsh" ? { ...e, enabled: false } : e)));
    const r = importJson(u, off);
    assert.deepEqual([r.errors, r.conflicts, r.updated, r.created, r.messages], [[], [], 0, 0, []]);
    assert.equal(cardNamed("Odile Marsh").rel, draft);
    assert.equal(move(draft, "characters"), ODILE);
    assert.equal(u.read(ODILE), file);
    assert.ok(exported().every((e) => e.enabled));
  }
});

test("a draft enabled on JanitorAI: asks whether to publish it", () => {
  importJson(u, uploaded());
  const draft = move(ODILE, "_drafts"), data = exported(); // exported, but not imported again before the change
  online(data, "Odile Marsh", (e) => { e.enabled = true; });
  const { conflicts } = importJson(u, data);
  assert.deepEqual(conflicts.map((c) => [c.path, c.field, c.local, c.online]), [[draft, "enabled", "off", "on"]]);
  for (const f of ["world", "world.yaml", "dist"]) cpSync(join(dir, f), join(dir, "copy", f), { recursive: true });

  importJson(u, data, { keep: "local" });
  assert.equal(cardNamed("Odile Marsh").rel, draft);
  assert.deepEqual(importJson(u, data).conflicts, []); // asked only once
  assert.equal(exported().find((e) => e.name === "Odile Marsh")!.enabled, false);

  u = new Universe(join(dir, "copy"));
  importJson(u, data, { keep: "online" });
  assert.equal(cardNamed("Odile Marsh").rel, "_inbox/odile-marsh.md");
  assert.ok(!existsSync(u.file(draft)));
  assert.deepEqual(exported(), data);
});

const turn = (rel: string, enabled: boolean) => saveCard(u, rel, hash(u.read(rel)), { fields: { enabled } });
const enabledIn = (data: Record<string, any>[], name: string) => data.find((e) => e.name === name)!.enabled;

test("a disabled card leaves the lists, and turns off what is inside at any depth but not its own switch", () => {
  saveCard(u, LOFT, hash(u.read(LOFT)), { fields: { keys: ["loft"] }, body: "An attic." });
  turn(LOFT, false);
  assert.doesNotMatch(exported().find((e) => e.name === "Harbor")!.content, /Net loft/);
  const files = [BELL, LOFT].map((p) => u.read(p));
  turn(HARBOR, false);
  const off = exported();
  assert.deepEqual(["Harbor", "The Drowned Bell", "Net loft", "Odile Marsh"].map((n) => enabledIn(off, n)), [false, false, false, true]);
  assert.doesNotMatch(off.find((e) => e.name === "Saltmere")!.content, /Harbor/);
  assert.equal(simulate("the drowned bell", u.loadAll()).total, 0);
  const draft = createCard(u, { name: "Tide clock", to: "_drafts" });
  saveCard(u, draft, hash(u.read(draft)), { fields: {}, body: "Ticks." });
  move(draft, HARBOR);
  assert.equal(enabledIn(exported(), "Tide clock"), false);
  turn(HARBOR, true);
  assert.deepEqual([BELL, LOFT].map((p) => u.read(p)), files);
  const on = exported();
  assert.deepEqual(["Harbor", "The Drowned Bell", "Net loft", "Tide clock"].map((n) => enabledIn(on, n)), [true, true, false, true]);

  turn("factions/ferry-guild.md", false);
  const book = createCard(u, { name: "Poem", to: "factions/ferry-guild/ines-corran/cargo-ledger.md", type: "lore" });
  saveCard(u, book, hash(u.read(book)), { fields: {}, body: "Rhymes." });
  assert.deepEqual(["Ferry Guild", "Ines Corran", "Poem", "Harbor"].map((n) => enabledIn(exported(), n)), [false, false, false, true]);
  assert.ok(cardNamed("Ines Corran").enabled);
});

test("what was inside a removed card that was off does not come back on in the inbox", () => {
  turn(HARBOR, false);
  removeCard(u, HARBOR, hash(u.read(HARBOR)), "inbox");
  assert.equal(enabledIn(exported(), "The Drowned Bell"), false);
});

test("import: a card that is off because of the one around it keeps its own switch", () => {
  importJson(u, uploaded());
  const on = exported();
  turn(HARBOR, false);
  const off = exported(), bell = u.read(BELL);
  let r = importJson(u, off);
  assert.deepEqual([r.conflicts, r.updated, r.messages, u.read(BELL)], [[], 0, [], bell]);

  online(off, "The Drowned Bell", (e) => { e.enabled = true; }); // Harbor is still off there: only told
  r = importJson(u, off);
  assert.deepEqual([r.conflicts, u.read(BELL)], [[], bell]);
  assert.match(r.messages.join(), /"Harbor", which contains it, is off here/);
  online(off, "The Drowned Bell", (e) => { e.enabled = false; });
  importJson(u, off);

  online(off, "Harbor", (e) => { e.enabled = true; }); // turned on there: what is inside follows
  r = importJson(u, off);
  assert.deepEqual([r.conflicts, u.read(BELL)], [[], bell]);
  assert.deepEqual(exported().map((e) => e.enabled), on.map((e) => e.enabled));

  const again = exported();
  importJson(u, again);
  for (const n of ["Harbor", "The Drowned Bell"]) online(again, n, (e) => { e.enabled = false; });
  r = importJson(u, again); // turned off there
  assert.deepEqual([r.conflicts, u.read(BELL), cardNamed("Harbor").enabled], [[], bell, false]);
});

test("import: the switch follows JanitorAI, and asks only when it was also changed here", () => {
  importJson(u, uploaded());
  const on = exported(), off = structuredClone(on);
  online(off, "Odile Marsh", (e) => { e.enabled = false; });
  assert.equal(importJson(u, off).conflicts.length, 0);
  assert.equal(cardNamed("Odile Marsh").enabled, false);
  assert.equal(importJson(u, on).conflicts.length, 0);
  assert.equal(cardNamed("Odile Marsh").enabled, true);

  turn(ODILE, false);
  assert.equal(importJson(u, on).conflicts.length, 0); // never exported since: only changed here
  assert.equal(cardNamed("Odile Marsh").enabled, false);
  exported();
  assert.deepEqual(importJson(u, on).conflicts.map((c) => [c.field, c.local, c.online]), [["enabled", "off", "on"]]);
  importJson(u, on, { keep: "online" });
  assert.equal(cardNamed("Odile Marsh").enabled, true);
});

const imported = (name: string, tags: string[]) => {
  importJson(u, [...uploaded(), { id: `new-${name}`, name, tags, content: "Text.", key: [name] }]);
  return cardNamed(name).rel;
};

test("import: a new card goes to the section of its main tag", () => {
  const data = uploaded();
  const add = (name: string, tags?: string[]) => data.push({ id: `new-${name}`, name, tags, content: "Text.", key: [name], priority: data.length + 1, insertion_order: 100 * (data.length + 1) });
  add("Gulls", ["faction", "character"]);
  add("Compass", ["Magic"]);
  add("Oath", ["important", "lore"]);
  add("Star", ["important"]);
  add("Dream", ["Sea Omen"]);
  add("Cove", ["Location"]);
  add("Loose");
  add("Tides", ["world"]);
  const r = importJson(u, data);
  assert.deepEqual([r.errors, r.conflicts, r.created, r.toSort], [[], [], 8, 1]);
  assert.deepEqual(["Gulls", "Compass", "Oath", "Star", "Dream", "Cove", "Loose", "Tides"].map((n) => cardNamed(n).rel), [
    "factions/gulls.md", "magic/compass.md", "lore/oath.md", "important/star.md", "sea-omen/dream.md", "locations/cove.md", "_inbox/loose.md", "world/tides.md",
  ]);
  const out = exported();
  for (const e of data) assert.deepEqual(out.find((o) => o.name === e.name)!.tags, e.tags ?? [], e.name);
  assert.deepEqual(importJson(u, out).messages, []);

  // The spelling seen online is used for new cards, also for an unknown tag.
  for (const [dir, tag] of [["magic", "Magic"], ["sea-omen", "Sea Omen"], ["events", "event"]] as const) {
    const rel = createCard(u, { name: `Second ${dir}`, to: dir });
    assert.deepEqual(u.loadAll().find((c) => c.rel === rel)!.tags, [tag]);
  }
});

test("moving a card to another section only changes its main tag", () => {
  const rel = imported("Gulls", ["faction", "secret", "character"]), tags = () => cardNamed("Gulls").tags;
  let now = move(rel, "items");
  assert.deepEqual(tags(), ["item", "secret", "character"]);
  now = move(now, "characters");
  assert.deepEqual(tags(), ["character", "secret"]);
  now = move(now, "_drafts");
  assert.deepEqual(tags(), ["character", "secret"]);
  now = move(now, HARBOR);
  assert.deepEqual(tags(), ["character", "secret"]);
  now = move(now, "locations");
  assert.deepEqual(tags(), ["location", "secret"]);
  now = move(now, "_inbox");
  assert.deepEqual(tags(), ["location", "secret"]);
  const before = u.read(ODILE);
  assert.equal(move(move(ODILE, "lore"), "characters"), ODILE);
  assert.equal(u.read(ODILE), before);
});

test("a card follows its main tag when it is edited here or online, but not a card inside another one", () => {
  const save = (rel: string, tags: string[]) => saveCard(u, rel, hash(u.read(rel)), { fields: { tags } }).path;
  createCard(u, { name: "Brass lamp", to: ODILE, type: "items" });
  assert.equal(save(ODILE, ["faction", "character"]), "factions/odile-marsh.md");
  assert.deepEqual([cardNamed("Brass lamp").rel, cardNamed("Brass lamp").tags], ["factions/odile-marsh/brass-lamp.md", ["item"]]);
  assert.equal(save(BELL, ["character", "location"]), BELL);
  importJson(u, uploaded());
  const data = exported();
  online(data, "Odile Marsh", (e) => { e.tags = ["history"]; });
  online(data, "The Drowned Bell", (e) => { e.tags = ["culture"]; });
  const r = importJson(u, data);
  assert.deepEqual([r.conflicts, cardNamed("Odile Marsh").rel, cardNamed("The Drowned Bell").rel], [[], "history/odile-marsh.md", BELL]);
  assert.equal(cardNamed("Brass lamp").rel, "history/odile-marsh/brass-lamp.md");
  const list = "Locations:\n- Net loft: Shared attic where fishers mend nets and settle disputes\nCulture:\n- The Drowned Bell: Inn built around a ship's bell, known for its eel pie";
  assert.ok(exported().find((e) => e.name === "Harbor")!.content.endsWith(list));
  assert.deepEqual(importJson(u, data).messages, []);
});

test("importing again never moves a card out of the tree", () => {
  importJson(u, uploaded());
  move(cardNamed("The Drowned Bell").rel, "factions/ferry-guild/ines-corran.md");
  move("locations/cliff-top.md", HARBOR);
  const before = u.paths(), data = exported();
  const r = importJson(u, data);
  assert.deepEqual([r.conflicts, r.updated, r.created, r.messages, u.paths()], [[], 0, 0, [], before]);
});

test("a draft published online comes with what is inside it, which stays off unless it is on there too", () => {
  importJson(u, uploaded());
  move("factions/ferry-guild.md", "_drafts");
  const data = exported();
  assert.deepEqual(["Ferry Guild", "Ines Corran"].map((n) => enabledIn(data, n)), [false, false]);
  importJson(u, data);
  online(data, "Ferry Guild", (e) => { e.enabled = true; });
  importJson(u, data, { keep: "online" });
  assert.equal(cardNamed("Ines Corran").rel, "_inbox/ferry-guild/ines-corran.md");
  assert.deepEqual(["Ferry Guild", "Ines Corran"].map((n) => enabledIn(exported(), n)), [true, false]);
});

test("a card that waited in the inbox is sorted by the next import", () => {
  importJson(u, uploaded());
  const data = exported(), rel = createCard(u, { name: "Gulls", to: "_inbox" });
  saveCard(u, rel, hash(u.read(rel)), { fields: {}, body: "Text." });
  data.push({ ...exported().at(-1)!, id: "new", tags: ["faction"] });
  assert.equal(importJson(u, data).created, 0);
  assert.equal(cardNamed("Gulls").rel, "factions/gulls.md");
});

test("sections: add, remove when empty", () => {
  addSection(u, "events");
  assert.ok(sections(u).includes("events"));
  const rel = createCard(u, { name: "Gulls", to: "events" });
  assert.throws(() => removeSection(u, "events"), /still has files/);
  remove(rel);
  removeSection(u, "events");
  assert.ok(!sections(u).includes("events"));
  assert.equal(restoreCard(u, listTrash(u)[0]!.file), rel);
  for (const dir of ["../x", "nope"]) assert.throws(() => addSection(u, dir), /unknown/);
  for (const dir of ["characters", "locations", "_drafts", "..", "."]) assert.throws(() => removeSection(u, dir), /cannot be removed/);
});

test("a card uploaded before it had an id, then turned into a draft, gets its id", () => {
  const data = uploaded(), files = u.paths().length;
  move(ODILE, "_drafts");
  const r = importJson(u, data);
  assert.deepEqual([r.errors, r.conflicts, r.created, u.paths().length], [[], [], 0, files]);
  assert.equal(cardNamed("Odile Marsh").id, data.find((e) => e.name === "Odile Marsh")!.id);
});

test("everything from JanitorAI survives an import, an edit and an export", () => {
  const plain = { ...DEFAULTS, tags: [], keysecondary: [], keysecondaryRaw: "", selectiveLogic: 0 };
  const data: Record<string, any>[] = [
    {
      ...plain, id: "a", name: "Script", content: "Fog.", key: ["fog"], keysRaw: "fog", priority: 1, insertion_order: 100,
      activationMode: "script", activationScript: "// night\nif (hour > 20) {\r\n\treturn \"yes\";   \n}\n---\n# 'end'\n",
      extensions: { deep: { on: [1, 2.5, null, "yes"], "12:30": "2024-01-01" } },
      inclusionGroupRaw: "weather:2", groupWeight: 40, prioritizeInclusion: true, probability: 35,
    },
    { ...plain, id: "b", name: "Regex", content: "Lamps.", key: ["/lamps?/i", "/fo{1,2}/"], keysRaw: "/lamps?/i,/fo{1,2}/", priority: 2, insertion_order: 200 },
    { ...plain, id: "c", name: "Unknown", content: "Tide.", key: ["tide"], keysRaw: "tide", priority: 3, insertion_order: 300, future: { js: "x => x" }, summary: "theirs", order: 77, janitor: 1 },
    { ...plain, id: "d", name: "No key", content: "Bell.", key: [], keysRaw: "", priority: 4, insertion_order: 400, activationScript: "return true" },
  ];
  const check = (entries: Record<string, any>[]) => {
    const w = new Universe(mkdtempSync(join(dir, "w-")));
    assert.deepEqual(importJson(w, entries).errors, []);
    assert.deepEqual(JSON.parse(build(w).json!), entries);
    for (const rel of w.paths()) saveCard(w, rel, hash(w.read(rel)), { fields: { summary: "mine" }, body: "Edited." });
    assert.deepEqual(JSON.parse(build(w).json!), entries.map((e) => ({ ...e, content: "Edited." })));
    return w;
  };
  const w = check(data);
  saveCard(w, "_inbox/regex.md", hash(w.read("_inbox/regex.md")), { fields: { keys: ["lamp"] } });
  assert.equal(JSON.parse(build(w).json!)[1].keysRaw, "lamp");
  check(data.map((e, i) => ({ ...e, priority: 10, insertion_order: [5, 1, 5, 30][i] }))); // any other numbering
});

const cardNamed = (name: string) => u.loadAll().find((c) => c.name === name)!;
const edit = (name: string, fields: Record<string, unknown>, body?: string) => {
  const { rel } = cardNamed(name);
  saveCard(u, rel, hash(u.read(rel)), { fields, body });
};
/** Edits an entry as the user would on JanitorAI. */
const online = (data: Record<string, any>[], name: string, changes: (e: Record<string, any>) => void) => {
  const e = data.find((x) => x.name === name)!;
  changes(e);
  return e;
};

test("the first import after an upload links the ids and brings the online edits", () => {
  const data = uploaded(), local = u.loadAll();
  online(data, "Odile Marsh", (e) => { e.content += " More."; e.activationScript = "return 1"; e.future = { a: 1 }; });
  online(data, "Harbor", (e) => { e.content = e.content.replace("dusk", "midnight"); });
  online(data, "Saltmere", (e) => { e.name = "Saltmere Isle"; e.content = "New. " + e.content; });
  const r = importJson(u, data);
  assert.deepEqual([r.errors, r.conflicts, r.updated, r.created], [[], [], 8, 0]);
  const odile = cardNamed("Odile Marsh");
  assert.deepEqual([odile.id, odile.meta.activationScript, odile.janitor], ["id-1", "return 1", { future: { a: 1 } }]);
  assert.match(odile.body, / More\.$/);
  assert.match(cardNamed("Harbor").body, /midnight[\s\S]*\n\{\{children\}\}$/);
  assert.match(cardNamed("Saltmere Isle").body, /^New\.[\s\S]*\n\{\{children:location\}\}$/);
  assert.match(u.read("characters/bram-tillery.md"), /# "the last ferryman"/);
  assert.equal(u.loadAll().length, local.length);
  assert.deepEqual(exported().map((e) => e.content), data.map((e) => e.content));
  assert.equal(importJson(u, exported()).updated, 0);
});

test("import keeps local edits, and merges edits of different fields", () => {
  importJson(u, uploaded());
  const data = exported();
  edit("Bram Tillery", { keys: ["Bram", "boatman"] }, "Local text.");
  edit("Net loft", { summary: "A new description" }); // changes the generated list of Harbor
  online(data, "Bram Tillery", (e) => { e.probability = 50; e.enabled = false; });
  online(data, "Harbor", (e) => { e.content = e.content.replace("dusk", "midnight"); });
  const r = importJson(u, data);
  assert.deepEqual([r.conflicts, r.updated], [[], 2]);
  const bram = cardNamed("Bram Tillery");
  assert.deepEqual([bram.keys, bram.body, bram.meta.probability, bram.enabled], [["Bram", "boatman"], "Local text.", 50, false]);
  assert.match(exported()[2]!.content, /midnight[\s\S]*A new description/);
});

test("a field changed on both sides is asked for, and nothing is written meanwhile", () => {
  importJson(u, uploaded());
  const data = exported();
  edit("Bram Tillery", {}, "Mine.");
  online(data, "Bram Tillery", (e) => { e.content = "Theirs."; });
  online(data, "Odile Marsh", (e) => { e.probability = 10; });
  const asked = importJson(u, data), conflict = asked.conflicts[0]!;
  assert.deepEqual([asked.conflicts.length, conflict.field, conflict.local, conflict.online], [1, "text", "Mine.", "Theirs."]);
  assert.equal(cardNamed("Odile Marsh").meta.probability, undefined);
  const mine = importJson(u, data, { keep: { [conflict.key]: "local" } });
  assert.equal(cardNamed("Bram Tillery").body, "Mine.");
  const saved = /is in (.*)$/.exec(mine.messages.find((m) => m.includes("did not keep"))!)![1]!;
  assert.equal(readFileSync(join(dir, saved), "utf8"), "Theirs.\n");
  assert.deepEqual(importJson(u, data).conflicts, []); // settled once and for all
  online(data, "Bram Tillery", (e) => { e.content = "Theirs again."; });
  importJson(u, data, { keep: "online" });
  assert.equal(cardNamed("Bram Tillery").body, "Theirs again.");
});

test("an export that was never uploaded does not make local work look old", () => {
  importJson(u, uploaded());
  const data = exported();
  edit("Bram Tillery", {}, "Local work.");
  edit("Odile Marsh", {}, "More local work.");
  exported(); // copied, never uploaded
  online(data, "Bram Tillery", (e) => { e.content = "Theirs."; });
  const r = importJson(u, data);
  assert.deepEqual(r.conflicts.map((c) => c.name), ["Bram Tillery"]);
  assert.equal(importJson(u, data, { keep: "local" }).errors.length, 0);
  assert.equal(cardNamed("Odile Marsh").body, "More local work.");
});

test("a generated list edited online is asked for", () => {
  const data = uploaded();
  online(data, "Harbor", (e) => { e.content = e.content.replace("- Net loft: ", "- Net loft: HUGE "); });
  const [conflict] = importJson(u, data).conflicts;
  assert.match(conflict!.note!, /automatic list/);
  importJson(u, data, { keep: "local" });
  assert.match(cardNamed("Harbor").body, /\{\{children\}\}$/);
});

test("an empty list keeps its placeholder when the text changes online", () => {
  const rel = createCard(u, { name: "Salt Flats", to: "locations" }), save = (body: string) => saveCard(u, rel, hash(u.read(rel)), { fields: {}, body });
  for (const [i, body] of ["Flat.\n\n{{children}}", "Shops:\n{{children}}\n\nEnd.", "Flat.\n\n{{children}}\n\nEnd."].entries()) {
    save(body);
    importJson(u, i ? exported() : uploaded());
    const data = exported();
    online(data, "Salt Flats", (e) => { e.content = `White ${i}.\n\n${e.content}`; });
    assert.deepEqual(importJson(u, data).conflicts, []);
    assert.equal(cardNamed("Salt Flats").body, `White ${i}.\n\n${body}`);
  }
});

test("the order follows JanitorAI unless it only changed here", () => {
  importJson(u, uploaded());
  const names = () => exported().map((e) => e.name), swap = (data: Record<string, any>[]) => {
    [data[0], data[1]] = [data[1]!, data[0]!];
    return data.map((e, i) => ({ ...e, priority: i + 1, insertion_order: (i + 1) * 100 }));
  };
  const before = names(), data = exported();
  importJson(u, swap(data));
  assert.deepEqual(names().slice(0, 2), [before[1], before[0]]);
  const same = exported();
  edit("Odile Marsh", { order: 0 });
  importJson(u, same);
  assert.equal(names()[0], "Odile Marsh");
});

test("import rejects missing and duplicate ids without writing", () => {
  const before = u.read(ODILE), data = uploaded();
  delete data[0]!.id;
  data[2]!.id = data[1]!.id;
  assert.equal(importJson(u, data).errors.length, 2);
  assert.equal(u.read(ODILE), before);
});

test("an id changed online stops the import unless accepted", () => {
  importJson(u, uploaded());
  const data = exported();
  data[0]!.id = "new-id";
  const refused = importJson(u, data);
  assert.ok(refused.needsAcceptIds && refused.errors.length === 1);
  assert.equal(importJson(u, data, { acceptIds: true }).errors.length, 0);
  assert.equal(parseCard(ODILE, u.read(ODILE)).id, "new-id");
});

test("build stops when an id was changed, erased or is gone, unless accepted", () => {
  importJson(u, uploaded());
  replace(ODILE, "id: id-1", "id: other");
  assert.match(build(u).idErrors[0]!.message, /replaced with other/);
  replace(ODILE, "id: other\n", "");
  assert.match(build(u).idErrors[0]!.message, /erased/);
  rmSync(u.file(ODILE));
  const r = build(u);
  assert.match(r.idErrors[0]!.message, /gone/);
  assert.equal(r.json, undefined);
  assert.ok(build(u, true).json);
});

test("accepting that one card is gone settles only that one", () => {
  importJson(u, uploaded());
  const bram = "characters/bram-tillery.md", hashOf = (path: string) => hash(u.read(path)), gone = () => build(u).idErrors.map((p) => p.goneId);
  const idOf = (path: string) => parseCard(path, u.read(path)).id!, odileId = idOf(ODILE), bramId = idOf(bram);
  acceptGone(u, odileId); // it is not gone: nothing changes
  removeCard(u, ODILE, hashOf(ODILE));
  removeCard(u, bram, hashOf(bram));
  assert.deepEqual(gone().sort(), [odileId, bramId].sort());
  assert.deepEqual(idProblems(u.loadAll(), u.knownIds(), [ODILE]).gone.map((p) => p.goneId), [bramId]); // unreadable is not gone
  acceptGone(u, odileId);
  assert.deepEqual(gone(), [bramId]); // the export is still protected
  restoreCard(u, listTrash(u).find((t) => t.id === bramId)!.file);
  assert.deepEqual(gone(), []);
  assert.ok(build(u).json);
  restoreCard(u, listTrash(u)[0]!.file);
  assert.equal(idOf(ODILE), odileId);
  assert.ok(build(u).json);
});

test("diff marks the words that are only on one side", () => {
  const marked = (a: string, b: string) => diffWords(a, b).map((side) => side.map((p) => (p.changed ? `[${p.text}]` : p.text)).join(""));
  assert.deepEqual(marked("He always refuses to sail.", "He refuses to swim far. Ever."), ["He [always ]refuses to [sail].", "He refuses to [swim far. Ever]."]);
  assert.deepEqual(marked("same", "same"), ["same", "same"]);
  assert.deepEqual(marked("", "new"), ["", "[new]"]);
  const long = (w: string) => Array.from({ length: 5000 }, (_, i) => w + i).join(" ");
  assert.equal(diffWords(long("a"), long("b"))[1].map((p) => p.text).join(""), long("b"));
});

test("simulator: secondary keys, whole words, constant", () => {
  const cards = u.loadAll();
  const names = (text: string) => simulate(text, cards).hits.map((h) => [h.name, h.triggered]);
  assert.deepEqual(names("I ask BRAM about the trip"), [["Bram Tillery", true]]);
  assert.deepEqual(names("Bram tells a ghost story"), [["Bram Tillery", false]]);
  assert.deepEqual(names("dinner"), []); // "inn" is only part of the word
});

test("checks report typos, generic and shared keys", () => {
  replace(ODILE, "keys: [Odile, lighthouse keeper]", "keys: [Oddile, sea, quay]");
  const messages = lint(u.loadAll(), u.config()).map((p) => p.message).join("\n");
  assert.match(messages, /"Oddile", is it a typo/);
  assert.match(messages, /very generic key "sea"/);
  assert.match(messages, /key "quay" is shared/);
  assert.equal(closest("harbro", ["arbor", "harbor"], 0.8), "harbor");
});

test("editing keeps the id, unknown order and comments; conflicts are refused", () => {
  const rel = "characters/bram-tillery.md", before = u.read(rel);
  saveCard(u, rel, hash(before), { fields: { keys: ["Bram", "no"], enabled: true } });
  assert.equal(u.read(rel), before.replace("keys: [Bram, ferryman]", "keys: [Bram, 'no']"));
  assert.throws(() => saveCard(u, rel, hash(before), { fields: {} }), ConflictError);
  assert.throws(() => saveCard(u, rel, hash(u.read(rel)), { fields: { id: "x" } }), /cannot be edited/);
});

test("create, move and trash stay inside the universe", () => {
  const rel = createCard(u, { name: "Tide Clock", to: HARBOR, type: "items" }), h = hash(u.read(rel));
  for (const to of ["../outside", "../outside.md", "characters/x", "characters/../../.."]) {
    assert.throws(() => moveCard(u, rel, h, to), /invalid path/);
    assert.throws(() => createCard(u, { name: "x", to }), /invalid path/);
  }
  const moved = move(rel, "locations/cliff-top.md");
  assert.ok(!existsSync(u.file(rel)) && existsSync(u.file(moved)));
  remove(moved);
  assert.ok(!existsSync(u.file(moved)) && readFileSync(join(u.trash, listTrash(u)[0]!.file), "utf8").includes("Tide Clock"));
});

test("an unreadable card is reported and the others still load", () => {
  writeFileSync(u.file("characters/broken.md"), "no header");
  const { cards, invalid } = u.load();
  assert.equal(cards.length, 13);
  assert.equal(invalid[0]!.path, "characters/broken.md");
  assert.throws(() => build(u), /broken\.md/);
});

test("Windows line endings and a BOM are accepted", () => {
  const c = parseCard("a.md", "﻿---\r\nname: A\r\nkeys: [a]\r\n---\r\nText\r\n");
  assert.equal(formatCard(c), "---\nname: A\nkeys: [a]\n---\nText\n");
});

test("a world with areas and places is converted, after a copy, without changing its export", () => {
  const old = join(dir, "old"), card = (path: string, head: string, body = "") => {
    mkdirSync(dirname(join(old, "world", path)), { recursive: true });
    writeFileSync(join(old, "world", path), `---\n${head}\n---\n${body}\n`);
  };
  card("_index.md", "name: Isle\nid: w\norder: 1\nkeys: [isle]", "World: Isle\n\nAreas: {{areas}}");
  card("areas/north/_index.md", "name: North # kept\nid: a\norder: 2\nsummary: Cold\nkeys: [north]", "Cold.\n\nPoints of Interest:\n{{pois}}");
  card("areas/north/poi/mill.md", "name: Mill\nid: b\norder: 3\nkeys: [mill]", "Turns.");
  card("areas/north/poi/well.md", "name: Well\nsummary: Dry");
  card("areas/south/_index.md", "name: South", "");
  card("areas/ruins/poi/arch.md", "name: Arch");
  card("characters/ana.md", "name: Ana\nid: c\norder: 4\nkeys: [ana]", "Walks.");
  writeFileSync(join(old, "world.yaml"), "name: Isle # mine\n");
  const entry = (id: string, name: string, tag: string, content: string, priority: number, key: string) => ({
    ...DEFAULTS, id, name, content, tags: [tag], key: [key], keysRaw: key, keysecondary: [], keysecondaryRaw: "", selectiveLogic: 0, priority, insertion_order: priority * 100 });
  const before = [
    entry("w", "Isle", "world", "World: Isle\n\nAreas: - North: Cold\n- South", 1, "isle"),
    entry("a", "North", "location", "Cold.\n\nPoints of Interest:\n- Mill\n- Well: Dry", 2, "north"),
    entry("b", "Mill", "location", "Turns.", 3, "mill"), entry("c", "Ana", "character", "Walks.", 4, "ana"),
  ];
  const paths = ["_index.md", "areas/north/_index.md", "areas/north/poi/mill.md", "characters/ana.md"];
  const lists = [{ "{{areas}}": "- North: Cold\n- South" }, { "{{pois}}": "- Mill\n- Well: Dry" }];
  mkdirSync(join(old, "dist"));
  writeFileSync(join(old, "dist", "ids.json"), JSON.stringify(Object.fromEntries(before.map((e, i) => [e.id, { name: e.name, path: paths[i] }]))));
  writeFileSync(join(old, "dist", "sync.json"), JSON.stringify({
    entries: Object.fromEntries(before.map((e, i) => [`k${i}`, { entry: e, path: paths[i], ...(lists[i] && { lists: lists[i] }) }])), snapshots: [["k0", "k1", "k2", "k3"]] }));
  const trashed = join(old, ".trash", "2026-01-02T03-04-05-678Z", "areas", "north", "poi");
  mkdirSync(trashed, { recursive: true });
  writeFileSync(join(trashed, "barn.md"), "---\nname: Barn\n---\n");

  u = new Universe(old);
  const files = u.paths().map((p) => u.read(p)), backup = upgrade(u)!;
  assert.deepEqual(u.paths(), ["_index.md", "characters/ana.md", "locations/north.md", "locations/north/mill.md", "locations/north/well.md", "locations/ruins/arch.md", "locations/south.md"]);
  assert.ok(!existsSync(u.file("areas")));
  assert.match(u.read("locations/north.md"), /name: North # kept/);
  assert.deepEqual(exported().map((e) => e.content), before.map((e) => e.content));
  assert.deepEqual(exported(), before.map((e) => Object.fromEntries(Object.entries(e).sort(([a], [b]) => (a < b ? -1 : 1)))));
  before[1]!.content = before[1]!.content.replace("Cold.", "Colder.");
  const r = importJson(u, before);
  assert.deepEqual([r.errors, r.conflicts, r.updated, r.created], [[], [], 1, 0]);
  assert.equal(cardNamed("North").body, "Colder.\n\nPoints of Interest:\n{{children}}");
  assert.equal(restoreCard(u, listTrash(u)[0]!.file), "locations/north/barn.md");

  const copy = new Universe(backup);
  assert.deepEqual(copy.paths().map((p) => copy.read(p)), files);
  assert.match(readFileSync(u.settings, "utf8"), /name: Isle # mine\nlayout: 3/);
  assert.equal(upgrade(u), undefined);
  // Nothing to convert: only marked, without a copy. Then a section that happens to be named "areas" is left alone.
  const other = join(dir, "plain");
  cpSync(join(dir, "world"), join(other, "world"), { recursive: true });
  writeFileSync(join(other, "world.yaml"), "name: Plain\n");
  u = new Universe(other);
  assert.equal(upgrade(u), undefined);
  imported("Zone", ["areas"]);
  assert.deepEqual([upgrade(u), cardNamed("Zone").rel, existsSync(join(other, ".backup"))], [undefined, "areas/zone.md", false]);
});

test("the SillyTavern export has the same entries, in its own format, and leaves the JanitorAI side alone", () => {
  const janitor = exported(), before = readdirSync(join(dir, "dist")).map((f) => readFileSync(join(dir, "dist", f), "utf8"));
  replace(ODILE, "---\n", "---\nenabled: false\nprobability: 40\nminMessages: 3\ninclusionGroupRaw: crew\nactivationMode: script\nlogic: not_any\nsecondary: [ship]\ninsertion_order: 9000\n");
  const r = buildSillyTavern(u), { entries } = JSON.parse(r.json!) as { entries: Record<string, any> };
  const all = Object.values(entries), odile = all.find((e) => e.comment === "Odile Marsh");
  assert.deepEqual(Object.keys(entries), all.map((e) => String(e.uid)));
  assert.deepEqual(all.map((e) => [e.comment, e.key]), janitor.map((e) => [e.name, e.key]));
  assert.deepEqual([odile.disable, odile.probability, odile.delay, odile.group, odile.selectiveLogic, odile.keysecondary, odile.order],
    [true, 40, 3, "crew", 2, ["ship"], all.length]);
  assert.ok(all.every((e) => e.preventRecursion === true && !e.content.includes("{{children")));
  assert.deepEqual(r.notKept.map((n) => n.path), [ODILE]);
  assert.equal(readFileSync(r.out, "utf8"), r.json);
  assert.deepEqual(readdirSync(join(dir, "dist")).filter((f) => f.endsWith(".json")).map((f) => readFileSync(join(dir, "dist", f), "utf8")), before);
  const chained = Object.values(JSON.parse(buildSillyTavern(u, true).json!).entries as Record<string, any>);
  assert.ok(chained.every((e) => e.preventRecursion === false));
});

test("sections: only the missing headings are added, and an empty one is not exported", () => {
  const headings = headingsFor(["character"]), odile = u.loadAll().find((c) => c.rel === ODILE)!;
  assert.deepEqual(headingsFor(["item"]), []);
  const empty = addHeadings("", headings);
  assert.equal(empty.text.slice(0, empty.cursor), "## Identity\n");
  assert.equal(addHeadings(empty.text, headings).text, empty.text);
  const added = addHeadings("Tall.\n\n## appearance\nGrey braid.\n\n### Hands\nInk.", headings).text;
  assert.deepEqual(added.match(/^## .*/gm), ["## appearance", "## Identity", "## Voice & behavior", "## Ties"]);

  const before = exported(), { text } = addHeadings(odile.body, headings);
  saveCard(u, ODILE, hash(u.read(ODILE)), { fields: {}, body: text });
  assert.deepEqual(exported(), before);
  saveCard(u, ODILE, hash(u.read(ODILE)), { fields: {}, body: text.replace("## Ties", "## Ties\nBram Tillery.") });
  assert.equal(exported().find((e) => e.name === "Odile Marsh")!.content, `${odile.body}\n\n## Ties\nBram Tillery.`);
  saveCard(u, ODILE, hash(u.read(ODILE)), { fields: {}, body: empty.text });
  assert.ok(!exported().some((e) => e.name === "Odile Marsh"));
});

test("sections: other headings are exported as they are, even empty", () => {
  const body = "# Odile\n\n## Notes\n\n## Secrets\nNone.\n\n##";
  saveCard(u, ODILE, hash(u.read(ODILE)), { fields: {}, body });
  assert.equal(exported().find((e) => e.name === "Odile Marsh")!.content, body);
});

test("sections: an import brings an online edit without a question, and keeps the empty ones otherwise", () => {
  const odile = u.loadAll().find((c) => c.rel === ODILE)!, body = addHeadings(odile.body, headingsFor(["character"])).text.trim();
  saveCard(u, ODILE, hash(u.read(ODILE)), { fields: {}, body });
  const online = uploaded();
  importJson(u, online);
  assert.equal(u.loadAll().find((c) => c.rel === ODILE)!.body, body);
  online.find((e) => e.name === "Odile Marsh")!.content = "Changed online.";
  assert.deepEqual(importJson(u, online).conflicts, []);
  assert.equal(u.loadAll().find((c) => c.rel === ODILE)!.body, "Changed online.");
});

test("sections: the list of what is inside goes before them", () => {
  const rel = "locations/cove.md";
  writeFileSync(u.file(rel), "---\nname: Cove\nkeys: [cove]\n---\nA cove.\n\n## Overview\nSmall.\n\n## People\n");
  createCard(u, { name: "Cave", to: rel, type: "location" });
  assert.match(u.read(rel), /A cove\.\n\n\{\{children\}\}\n\n## Overview\nSmall\.\n\n## People/);
});
