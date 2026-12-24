import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { DEFAULTS, parseCard, formatCard } from "../core/card.js";
import { diffWords } from "../core/diff.js";
import { addMissingLists, addSection, ConflictError, createCard, folders, moveCard, removeCard, removeSection, saveCard, trashCard } from "../core/edit.js";
import { build } from "../core/export.js";
import { importJson } from "../core/import.js";
import { lint } from "../core/lint.js";
import { closest } from "../core/similar.js";
import { simulate } from "../core/sim.js";
import { emptyTrash, listTrash, restoreCard } from "../core/trash.js";
import { hash, Universe } from "../core/universe.js";

const DEMO = fileURLToPath(new URL("../../demo", import.meta.url));
const ODILE = "characters/odile-marsh.md";
let dir: string, u: Universe;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "lore-test-"));
  for (const f of ["world", "world.yaml"]) cpSync(join(DEMO, f), join(dir, f), { recursive: true });
  u = new Universe(dir);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const exported = () => JSON.parse(build(u).json!) as Record<string, any>[];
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

test("build expands {{pois}} in rank order and skips cards without a text", () => {
  const entries = exported();
  assert.equal(entries.length, 6);
  assert.match(entries[2]!.content, /- The Drowned Bell: .*\n- Net loft: /);
});

test("the world card lists its areas, has the world tag and survives an import", () => {
  const world = exported()[5]!;
  assert.deepEqual([world.name, world.tags], ["Saltmere", ["world"]]);
  assert.match(world.content, /Areas:\n- Harbor: Crescent .*\n- Cliff-top: Windswept/);
  importJson(u, uploaded());
  assert.equal(importJson(u, exported()).messages.length, 0);
  assert.match(u.read("_index.md"), /\{\{areas\}\}/);
  assert.doesNotMatch(u.read("_index.md"), /tags/);
});

test("a universe without a world card has the same export as before", () => {
  const before = exported();
  rmSync(u.file("_index.md"));
  assert.deepEqual(exported(), before.slice(0, 5));
});

test("areas: create, list by name without a summary, delete", () => {
  const rel = createCard(u, { name: "Salt Flats", kind: "area" });
  assert.equal(rel, "areas/salt-flats/_index.md");
  assert.match(u.read(rel), /\nPoints of Interest:\n\{\{pois\}\}\n$/);
  assert.match(exported().find((e) => e.name === "Saltmere")!.content, /\n- Salt Flats$/);
  assert.throws(() => createCard(u, { name: "Again", kind: "world" }), /already exists/);
  assert.throws(() => moveCard(u, rel, hash(u.read(rel)), "areas/salt-flats/poi"), /has places/);
  assert.throws(() => moveCard(u, "_index.md", hash(u.read("_index.md")), "characters"), /cannot be moved/);
  trashCard(u, rel, hash(u.read(rel)));
  assert.ok(!existsSync(u.file("areas/salt-flats")));
  trashCard(u, "areas/harbor/_index.md", hash(u.read("areas/harbor/_index.md")));
  assert.ok(existsSync(u.file("areas/harbor/poi/net-loft.md")));
});

test("an imported card can become an area, a place or a character, and come back", () => {
  importJson(u, [{ id: "x", name: "Salt Flats", content: "White.", key: ["flats"], priority: 1, insertion_order: 100 },
    { id: "y", name: "Tide Clock", content: "Ticks.", key: ["clock"], priority: 2, insertion_order: 200 }]);
  const move = (rel: string, to: string) => moveCard(u, rel, hash(u.read(rel)), to);
  const text = u.read("_inbox/salt-flats.md");
  const area = move("_inbox/salt-flats.md", "areas");
  assert.equal(area, "areas/salt-flats/_index.md");
  assert.equal(u.read(area), text);
  const poi = move("_inbox/tide-clock.md", "areas/salt-flats/poi");
  assert.equal(u.read(area), text + "\nPoints of Interest:\n{{pois}}\n");
  assert.match(exported().find((e) => e.name === "Salt Flats")!.content, /^White\.\n\nPoints of Interest:\n- Tide Clock$/);
  assert.throws(() => move(area, "characters"), /has places/);
  assert.equal(move(poi, "characters"), "characters/tide-clock.md");
  assert.equal(move(area, "areas"), area);
  assert.equal(move(area, "_inbox"), "_inbox/salt-flats.md");
  assert.ok(!existsSync(u.file("areas/salt-flats")));
  createCard(u, { name: "Salt Flats", kind: "area" });
  assert.throws(() => move("_inbox/salt-flats.md", "areas"), /already exists/);
});

test("an area with places always has their list, and nothing else changes", () => {
  const rel = "areas/harbor/_index.md", before = u.read(rel);
  addMissingLists(u);
  assert.equal(u.read(rel), before);
  saveCard(u, rel, hash(before), { fields: {}, body: "Quays." });
  assert.match(u.read(rel), /\nQuays\.\n\nPoints of Interest:\n\{\{pois\}\}\n$/);
  saveCard(u, rel, hash(u.read(rel)), { fields: {}, body: "" }); // only a line in the world's list
  assert.doesNotMatch(u.read(rel), /pois/);
});

test("removing an area removes its places or moves them to the inbox", () => {
  const remove = (rel: string, placesTo?: "trash" | "inbox") => removeCard(u, rel, hash(u.read(rel)), placesTo);
  createCard(u, { name: "Net loft", kind: "card", dir: "_inbox" });
  assert.throws(() => remove("areas/harbor/_index.md"), /choose/);
  assert.deepEqual(remove("areas/harbor/_index.md", "inbox").moved, {
    "areas/harbor/poi/drowned-bell.md": "_inbox/drowned-bell.md", "areas/harbor/poi/net-loft.md": "_inbox/net-loft-2.md",
  });
  remove("areas/cliff-top/_index.md", "trash");
  assert.deepEqual(u.paths().filter((p) => p.startsWith("areas/")), []);
  assert.ok(!existsSync(u.file("areas/harbor")) && !existsSync(u.file("areas/cliff-top")));
  assert.deepEqual(remove(ODILE).moved, {});
});

test("trash can: list, restore in place or in the inbox, empty", () => {
  const remove = (rel: string, placesTo?: "trash" | "inbox") => removeCard(u, rel, hash(u.read(rel)), placesTo);
  const restore = (path: string) => restoreCard(u, listTrash(u).find((t) => t.path === path)!.file);
  const odile = u.read(ODILE), harbor = "areas/harbor/_index.md", bell = "areas/harbor/poi/drowned-bell.md";
  remove(ODILE);
  assert.deepEqual(listTrash(u).map((t) => [t.name, t.path, t.kind]), [["Odile Marsh", ODILE, "card"]]);
  assert.ok(Math.abs(listTrash(u)[0]!.removedAt - Date.now()) < 60_000);
  assert.ok(!build(u).json!.includes("lighthouse keeper"));
  assert.equal(restore(ODILE), ODILE);
  assert.equal(u.read(ODILE), odile);
  assert.deepEqual(readdirSync(u.trash), []);

  remove(harbor, "trash");
  assert.equal(restore("areas/harbor/poi/net-loft.md"), "_inbox/net-loft.md"); // its area is gone
  assert.equal(restore(harbor), harbor);
  assert.equal(restore(bell), bell);
  remove(ODILE);
  createCard(u, { name: "Odile Marsh", kind: "card", dir: "characters" });
  assert.equal(restore(ODILE), "_inbox/odile-marsh.md"); // its place is taken
  const draft = createCard(u, { name: "Tide clock", kind: "card", dir: "_drafts" });
  remove(draft);
  createCard(u, { name: "Tide clock", kind: "card", dir: "_drafts" });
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

const move = (rel: string, to: string) => moveCard(u, rel, hash(u.read(rel)), to);

test("drafts are exported as disabled, and are not checked", () => {
  const rel = createCard(u, { name: "Tide clock", kind: "card", dir: "_drafts" }), before = exported();
  saveCard(u, rel, hash(u.read(rel)), { fields: { keys: [] }, body: "Unfinished." });
  const after = exported(), r = build(u);
  assert.deepEqual(after.slice(0, -1), before);
  assert.deepEqual([after.at(-1)!.name, after.at(-1)!.enabled, r.count, r.disabled], ["Tide clock", false, 7, 1]);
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

const HARBOR = "areas/harbor/_index.md", BELL = "areas/harbor/poi/drowned-bell.md", LOFT = "areas/harbor/poi/net-loft.md";
const turn = (rel: string, enabled: boolean) => saveCard(u, rel, hash(u.read(rel)), { fields: { enabled } });
const enabledIn = (data: Record<string, any>[], name: string) => data.find((e) => e.name === name)!.enabled;

test("a disabled card leaves the lists, and an area turns off its places but not their own switch", () => {
  saveCard(u, LOFT, hash(u.read(LOFT)), { fields: { keys: ["loft"] }, body: "An attic." });
  turn(LOFT, false);
  assert.doesNotMatch(exported().find((e) => e.name === "Harbor")!.content, /Net loft/);
  const files = [BELL, LOFT].map((p) => u.read(p));
  turn(HARBOR, false);
  const off = exported();
  assert.deepEqual(["Harbor", "The Drowned Bell", "Net loft", "Odile Marsh"].map((n) => enabledIn(off, n)), [false, false, false, true]);
  assert.doesNotMatch(off.find((e) => e.name === "Saltmere")!.content, /Harbor/);
  assert.equal(simulate("the drowned bell", u.loadAll()).total, 0);
  const draft = createCard(u, { name: "Tide clock", kind: "card", dir: "_drafts" });
  saveCard(u, draft, hash(u.read(draft)), { fields: {}, body: "Ticks." });
  move(draft, "areas/harbor/poi");
  assert.equal(enabledIn(exported(), "Tide clock"), false);
  turn(HARBOR, true);
  assert.deepEqual([BELL, LOFT].map((p) => u.read(p)), files);
  const on = exported();
  assert.deepEqual(["Harbor", "The Drowned Bell", "Net loft", "Tide clock"].map((n) => enabledIn(on, n)), [true, true, false, true]);
});

test("places of a removed area that was off do not come back on in the inbox", () => {
  turn(HARBOR, false);
  removeCard(u, HARBOR, hash(u.read(HARBOR)), "inbox");
  assert.equal(enabledIn(exported(), "The Drowned Bell"), false);
});

test("import: a place that is off because of its area keeps its own switch", () => {
  importJson(u, uploaded());
  const on = exported();
  turn(HARBOR, false);
  const off = exported(), bell = u.read(BELL);
  let r = importJson(u, off);
  assert.deepEqual([r.conflicts, r.updated, r.messages, u.read(BELL)], [[], 0, [], bell]);

  online(off, "The Drowned Bell", (e) => { e.enabled = true; }); // its area is still off there: only told
  r = importJson(u, off);
  assert.deepEqual([r.conflicts, u.read(BELL)], [[], bell]);
  assert.match(r.messages.join(), /its area "Harbor" is off here/);
  online(off, "The Drowned Bell", (e) => { e.enabled = false; });
  importJson(u, off);

  online(off, "Harbor", (e) => { e.enabled = true; }); // turned on there: its places follow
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
  add("Compass", ["Item"]);
  add("Oath", ["important", "lore"]);
  add("Star", ["important"]);
  add("Dream", ["Sea Omen"]);
  add("Cove", ["Location"]);
  add("Loose");
  add("Tides", ["world"]);
  const r = importJson(u, data);
  assert.deepEqual([r.errors, r.conflicts, r.created, r.toSort], [[], [], 8, 2]);
  assert.deepEqual(["Gulls", "Compass", "Oath", "Star", "Dream", "Cove", "Loose", "Tides"].map((n) => cardNamed(n).rel), [
    "factions/gulls.md", "items/compass.md", "lore/oath.md", "important/star.md", "sea-omen/dream.md", "_inbox/cove.md", "_inbox/loose.md", "world/tides.md",
  ]);
  const out = exported();
  for (const e of data) assert.deepEqual(out.find((o) => o.name === e.name)!.tags, e.tags ?? [], e.name);
  assert.deepEqual(importJson(u, out).messages, []);

  // The spelling seen online is used for new cards, also for an unknown tag.
  for (const [dir, tag] of [["items", "Item"], ["sea-omen", "Sea Omen"], ["events", "event"]] as const) {
    const rel = createCard(u, { name: `Second ${dir}`, kind: "card", dir });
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
  now = move(now, "areas/harbor/poi");
  assert.deepEqual(tags(), ["location", "secret"]);
  now = move(now, "areas/cliff-top/poi");
  assert.deepEqual(tags(), ["location", "secret"]);
  now = move(now, "_inbox");
  assert.deepEqual(tags(), ["location", "secret"]);
  const before = u.read(ODILE);
  assert.equal(move(move(ODILE, "lore"), "characters"), ODILE);
  assert.equal(u.read(ODILE), before);
});

test("a card follows its main tag when it is edited here or online, but not areas and places", () => {
  assert.equal(saveCard(u, ODILE, hash(u.read(ODILE)), { fields: { tags: ["faction", "character"] } }), "factions/odile-marsh.md");
  assert.equal(saveCard(u, BELL, hash(u.read(BELL)), { fields: { tags: ["character", "location"] } }), BELL);
  importJson(u, uploaded());
  const data = exported();
  online(data, "Odile Marsh", (e) => { e.tags = ["history"]; });
  online(data, "Harbor", (e) => { e.tags = ["culture"]; });
  const r = importJson(u, data);
  assert.deepEqual([r.conflicts, cardNamed("Odile Marsh").rel, cardNamed("Harbor").rel], [[], "history/odile-marsh.md", HARBOR]);
  assert.deepEqual(exported(), data);
});

test("a card that waited in the inbox is sorted by the next import", () => {
  importJson(u, uploaded());
  const data = exported(), rel = createCard(u, { name: "Gulls", kind: "card", dir: "_inbox" });
  saveCard(u, rel, hash(u.read(rel)), { fields: {}, body: "Text." });
  data.push({ ...exported().at(-1)!, id: "new", tags: ["faction"] });
  assert.equal(importJson(u, data).created, 0);
  assert.equal(cardNamed("Gulls").rel, "factions/gulls.md");
});

test("sections: add, remove when empty", () => {
  addSection(u, "factions");
  assert.ok(folders(u).includes("factions"));
  const rel = createCard(u, { name: "Gulls", kind: "card", dir: "factions" });
  assert.throws(() => removeSection(u, "factions"), /still has files/);
  trashCard(u, rel, hash(u.read(rel)));
  removeSection(u, "factions");
  assert.ok(!folders(u).includes("factions"));
  assert.equal(restoreCard(u, listTrash(u)[0]!.file), rel);
  for (const dir of ["../x", "nope"]) assert.throws(() => addSection(u, dir), /unknown/);
  for (const dir of ["characters", "areas", "_drafts", "..", "."]) assert.throws(() => removeSection(u, dir), /cannot be removed/);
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
  assert.deepEqual([r.errors, r.conflicts, r.updated, r.created], [[], [], 6, 0]);
  const odile = cardNamed("Odile Marsh");
  assert.deepEqual([odile.id, odile.meta.activationScript, odile.janitor], ["id-1", "return 1", { future: { a: 1 } }]);
  assert.match(odile.body, / More\.$/);
  assert.match(cardNamed("Harbor").body, /midnight[\s\S]*\n\{\{pois\}\}$/);
  assert.match(cardNamed("Saltmere Isle").body, /^New\.[\s\S]*\n\{\{areas\}\}$/);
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
  assert.match(cardNamed("Harbor").body, /\{\{pois\}\}$/);
});

test("an empty list keeps its placeholder when the text changes online", () => {
  const rel = createCard(u, { name: "Salt Flats", kind: "area" });
  const data = uploaded();
  online(data, "Salt Flats", (e) => { e.content = "White and silent.\n\n" + e.content; });
  assert.deepEqual(importJson(u, data).conflicts, []);
  assert.match(u.read(rel), /White and silent\.[\s\S]*Points of Interest:\n\{\{pois\}\}\n$/);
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
  const rel = createCard(u, { name: "Tide Clock", kind: "card", dir: "areas/harbor/poi" });
  assert.equal(rel, "areas/harbor/poi/tide-clock.md");
  const h = hash(u.read(rel));
  assert.throws(() => moveCard(u, rel, h, "../outside"), /invalid path/);
  assert.throws(() => createCard(u, { name: "x", kind: "card", dir: "characters/../../.." }), /invalid path/);
  const moved = moveCard(u, rel, h, "areas/cliff-top/poi");
  assert.ok(!existsSync(u.file(rel)) && existsSync(u.file(moved)));
  const trashed = trashCard(u, moved, h);
  assert.ok(!existsSync(u.file(moved)) && readFileSync(trashed, "utf8").includes("Tide Clock"));
});

test("an unreadable card is reported and the others still load", () => {
  writeFileSync(u.file("characters/broken.md"), "no header");
  const { cards, invalid } = u.load();
  assert.equal(cards.length, 9);
  assert.equal(invalid[0]!.path, "characters/broken.md");
  assert.throws(() => build(u), /broken\.md/);
});

test("Windows line endings and a BOM are accepted", () => {
  const c = parseCard("a.md", "﻿---\r\nname: A\r\nkeys: [a]\r\n---\r\nText\r\n");
  assert.equal(formatCard(c), "---\nname: A\nkeys: [a]\n---\nText\n");
});
