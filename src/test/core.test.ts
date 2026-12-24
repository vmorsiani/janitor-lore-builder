import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { DEFAULTS, parseCard, formatCard } from "../core/card.js";
import { diffWords } from "../core/diff.js";
import { addMissingLists, ConflictError, createCard, moveCard, removeCard, saveCard, trashCard } from "../core/edit.js";
import { build } from "../core/export.js";
import { importJson } from "../core/import.js";
import { lint } from "../core/lint.js";
import { closest } from "../core/similar.js";
import { simulate } from "../core/sim.js";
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
