import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { build } from "../core/export.js";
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

test("the demo opens as a copy, which keeps its changes", () => {
  const root = openDemo(join(dir, "worlds")), u = new Universe(root), card = u.file("locations/harbor.md");
  assert.deepEqual(readdirSync(join(dir, "worlds")), ["Saltmere demo"]);
  assert.deepEqual(readdirSync(root).sort(), ["world", "world.yaml"]);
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
