import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { backUp } from "../core/backup.js";
import { upgrade } from "../core/upgrade.js";
import { build } from "../core/export.js";
import { deleteWorld, restoreWorld } from "../core/deleted.js";
import { importJson } from "../core/import.js";
import { lint } from "../core/lint.js";
import { Universe } from "../core/universe.js";
import { folderName } from "../core/names.js";
import { createWorld, listFolder, openDemo, openWorld, RecentWorlds, saveSettings } from "../core/worlds.js";

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "lore-worlds-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test("a new world has its settings and its world card, and can be exported at once", () => {
  const u = createWorld(" Isle: of \"Glass\" ", join(dir, "new folder", "glass"));
  assert.equal(u.root, join(dir, "new folder", "glass"));
  assert.equal(u.name, 'Isle: of "Glass"');
  assert.deepEqual(u.load().cards.map((c) => [c.rel, c.name]), [["_index.md", 'Isle: of "Glass"']]);
  assert.equal(build(u).count, 1);
  assert.throws(() => createWorld("Other", join(dir, "new folder")), /already exists/);
  assert.throws(() => createWorld("x", "relative/path"), /full path/);
  assert.throws(() => createWorld(" ", join(dir, "x")), /a name/);
});

test("the first import into a new world asks nothing", () => {
  const entry = (id: string, more: object) => ({ id, name: "Isle", tags: ["world"], key: [], content: "", case_sensitive: true, ...more });
  const other = entry("b", { name: "Bay", tags: ["location"], key: ["bay"], content: "Cold." });
  const into = (name: string, ...data: object[]) => {
    const u = createWorld("Isle", join(dir, name)), result = importJson(u, data);
    assert.deepEqual([result.errors, result.conflicts], [[], []]);
    return { u, result, world: u.loadAll().find((c) => c.isWorld)!, json: () => JSON.parse(build(u).json!) as Record<string, any>[] };
  };
  const list = "World: Isle\n\nLocations:\n- Bay: Mine";
  const full = into("full", entry("a", { content: list, key: ["isle", "sea"] }), other);
  assert.deepEqual([full.world.id, full.world.body], ["a", list]); // as it came
  assert.deepEqual(full.json().map((e) => [e.id, e.key, e.content, e.case_sensitive]), [["a", ["isle", "sea"], list, true], ["b", ["bay"], "Cold.", true]]);

  const constant = into("constant", entry("a", { content: "Always.", constant: true }), other);
  assert.deepEqual(constant.json().map((e) => [e.id, e.key, e.content]), [["a", [], "Always."], ["b", ["bay"], "Cold."]]);

  const data = [entry("a", {}), other], empty = into("empty", ...data);
  assert.deepEqual(empty.json().map((e) => [e.id, e.key, e.content, e.case_sensitive]),
    [["a", ["Isle"], "World: Isle\n\nLocations:\n- Bay", true], ["b", ["bay"], "Cold.", true]]);
  const again = importJson(empty.u, data);
  assert.deepEqual([again.conflicts, again.updated], [[], 0]);

  const without = into("without", other);
  assert.equal(without.result.messages.join(), "");
  assert.equal(without.json().length, 2);
});

test("the first import still asks about a world card that was edited", () => {
  const u = createWorld("Isle", join(dir, "edited")), card = u.file("_index.md");
  writeFileSync(card, readFileSync(card, "utf8").replace("World: Isle", "My own text."));
  const { conflicts } = importJson(u, [{ id: "a", name: "Isle", tags: ["world"], key: ["sea"], content: "Theirs." }]);
  assert.deepEqual(conflicts.map((c) => c.field), ["keys", "text"]);
});

test("the demo opens as a copy, which keeps its changes", () => {
  const root = openDemo(join(dir, "worlds")), u = new Universe(root), card = u.file("locations/harbor.md");
  assert.deepEqual(readdirSync(join(dir, "worlds")), ["Saltmere demo"]);
  assert.deepEqual(readdirSync(root).sort(), ["bots", "world", "world.yaml"]);
  assert.equal(u.name, "Saltmere");
  assert.deepEqual(lint(u.loadAll(), u.config()), []);
  writeFileSync(card, "changed");
  assert.equal(openDemo(join(dir, "worlds")), root);
  assert.equal(readFileSync(card, "utf8"), "changed");
  mkdirSync(join(dir, "other", "Saltmere demo"), { recursive: true });
  assert.throws(() => openDemo(join(dir, "other")), /not a world/);
});

test("folder names are valid on every system", () => {
  assert.deepEqual(["a/b\\c", "..", "con", "Fin. ", "Île d'Or"].map(folderName), ["a b c", "", "con_", "Fin", "Île d'Or"]);
});

test("opening needs a world.yaml, which can be added to a folder of cards", () => {
  assert.throws(() => openWorld(dir), /no world.yaml/);
  assert.throws(() => openWorld(join(dir, "missing")), /not found/);
  mkdirSync(join(dir, "world"));
  writeFileSync(join(dir, "world", "_index.md"), "---\nname: Old World\nkeys: [old]\n---\nText\n");
  assert.deepEqual(openWorld(dir), { needsWorldFile: true, suggestedName: "Old World" });
  assert.equal(new Universe(dir).exists(), false);
  assert.deepEqual(openWorld(dir, "Old World"), { root: dir });
  assert.equal(new Universe(dir).name, "Old World");
});

test("the folder list marks worlds and hides hidden folders", () => {
  createWorld("Zed", join(dir, "Zed"));
  mkdirSync(join(dir, "plain"));
  mkdirSync(join(dir, ".hidden"));
  const list = listFolder(dir);
  assert.deepEqual(list.folders.map((f) => [f.name, f.kind]), [["plain", "folder"], ["Zed", "world"]]);
  assert.equal(list.parent, tmpdir());
  assert.equal(listFolder(join(dir, "not", "there")).path, dir);
});

test("settings are saved with their comments", () => {
  const u = createWorld("A", join(dir, "A"));
  saveSettings(u, { name: "B", maxTokens: 200, genericKeys: ["sea", "no"] });
  const { name, maxTokens, genericKeys } = u.config();
  assert.deepEqual([name, maxTokens, [...genericKeys]], ["B", 200, ["sea", "no"]]);
  assert.match(readFileSync(u.settings, "utf8"), /# Words too common/);
  assert.throws(() => saveSettings(u, { name: "", maxTokens: 200, genericKeys: [] }), /a name/);
});

test("a world follows the limit of the tool, unless it has its own", () => {
  const u = createWorld("Limit", join(dir, "limit")), save = (maxTokens: number | null) => saveSettings(u, { name: "Limit", maxTokens, genericKeys: [] });
  assert.deepEqual([u.config().maxTokens, u.config().ownMaxTokens], [400, undefined]);
  save(250);
  assert.deepEqual([u.config().maxTokens, u.config().ownMaxTokens], [250, 250]);
  save(null);
  assert.equal(u.config().ownMaxTokens, undefined);
  // The former default was written in every world. Another limit was chosen.
  for (const [old, limit] of [[300, 400], [350, 350]]) {
    writeFileSync(u.settings, `name: Limit\n# Warn\nmax_tokens: ${old}\n# Words\ngeneric_keys: [sea]\nlayout: 3\n`);
    assert.equal(upgrade(u), undefined);
    assert.equal(u.config().maxTokens, limit);
    assert.match(readFileSync(u.settings, "utf8"), /# Words\ngeneric_keys: \[sea\]\nlayout: 4/);
  }
  save(300);
  assert.equal(upgrade(u), undefined);
  assert.equal(u.config().maxTokens, 300);
});

test("recent worlds: latest first, without the ones that are gone", () => {
  const recent = new RecentWorlds(join(dir, "recent.json"));
  assert.deepEqual(recent.list(), []);
  const a = createWorld("A", join(dir, "A")), b = createWorld("B", join(dir, "B"));
  for (const u of [a, b, a]) recent.add(u.root);
  assert.deepEqual(recent.list().map((w) => w.name), ["A", "B"]);
  rmSync(a.root, { recursive: true });
  assert.deepEqual(recent.list().map((w) => w.name), ["B"]);
  writeFileSync(join(dir, "recent.json"), "damaged");
  assert.deepEqual(recent.list(), []);
});

const allFiles = (root: string) => readdirSync(root, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => join(f.parentPath, f.name).slice(root.length + 1)).sort();

test("a deleted world is moved whole, other files stay, and it can be restored", () => {
  const recent = new RecentWorlds(join(dir, "recent.json")), root = join(dir, "worlds", "Isle"), u = createWorld("Isle", root);
  build(u);
  backUp(u);
  recent.add(root);
  const before = allFiles(root), text = readFileSync(u.settings, "utf8");
  assert.throws(() => deleteWorld(u, "isle", recent), /Type the name/);
  assert.throws(() => deleteWorld(u, undefined, recent), /Type the name/);
  assert.deepEqual(allFiles(root), before);

  const { folder, leftovers } = deleteWorld(u, " Isle ", recent);
  assert.deepEqual([leftovers, existsSync(root), recent.list().length], [false, false, 0]);
  assert.deepEqual(allFiles(folder), before);
  assert.deepEqual(recent.deleted(), [{ folder, from: root }]);
  assert.throws(() => restoreWorld(root, recent), /no longer there/);

  createWorld("Isle", root); // the name is free again
  const restored = restoreWorld(folder, recent);
  assert.equal(restored, `${root} 2`);
  assert.deepEqual(allFiles(restored), before);
  assert.equal(readFileSync(join(restored, "world.yaml"), "utf8"), text);
  assert.deepEqual([recent.deleted(), readdirSync(join(dir, "worlds")).sort()], [[], ["Isle", "Isle 2"]]);
});

test("deleting a world never touches the other files of its folder", () => {
  const recent = new RecentWorlds(join(dir, "recent.json")), root = join(dir, "mixed"), u = createWorld("Mixed", root);
  build(u);
  const mine = ["dist/my-app.js", "images/isle.png", "notes.txt"];
  for (const f of mine) { mkdirSync(join(root, f, ".."), { recursive: true }); writeFileSync(join(root, f), "mine"); }
  const { folder, leftovers } = deleteWorld(u, "Mixed", recent);
  assert.equal(leftovers, true);
  assert.deepEqual(allFiles(root), mine);
  assert.ok(!allFiles(folder).some((f) => mine.includes(f)));
  assert.equal(restoreWorld(folder, recent), root); // no other world there
  assert.ok(new Universe(root).exists());
  assert.ok(existsSync(join(root, "notes.txt")));
});

test("a world that cannot be moved whole is not changed", (t) => {
  if (process.platform === "win32" || process.getuid?.() === 0) return t.skip("needs folder permissions");
  const recent = new RecentWorlds(join(dir, "recent.json")), u = createWorld("Stuck", join(dir, "stuck"));
  build(u);
  const before = allFiles(u.root);
  chmodSync(join(u.root, "dist"), 0o500); // world/ can be moved, what is in dist/ cannot
  try { assert.throws(() => deleteWorld(u, "Stuck", recent), /Nothing was changed/); }
  finally { chmodSync(join(u.root, "dist"), 0o700); }
  assert.deepEqual(allFiles(u.root), before);
  assert.deepEqual([recent.deleted(), existsSync(join(dir, "Deleted worlds"))], [[], false]);
});
