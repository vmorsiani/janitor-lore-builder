import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import type { Home, Preview, State } from "../api.js";
import { Universe } from "../core/universe.js";
import { RecentWorlds } from "../core/worlds.js";
import { DEFAULTS } from "../core/config.js";
import { createLoreServer } from "../server.js";

const dir = mkdtempSync(join(tmpdir(), "lore-server-"));
cpSync(fileURLToPath(new URL("../../demo", import.meta.url)), dir, { recursive: true });
const universe = new Universe(dir), server = createLoreServer(new RecentWorlds(join(dir, "recent.json")));
const world = { "X-World": encodeURIComponent(dir) };
let base = "";

before(async () => {
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
after(() => { server.close(); server.closeAllConnections(); rmSync(dir, { recursive: true, force: true }); });

const post = (path: string, body: unknown, headers = {}) =>
  fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json", ...world, ...headers }, body: JSON.stringify(body) });
const getState = async () => (await (await fetch(`${base}/api/state`, { headers: world })).json()) as State;

test("save writes the file, and a stale hash is a conflict", async () => {
  const card = (await getState()).cards[0]!;
  const body = { path: card.path, hash: card.hash, edit: { fields: { name: "Renamed" } } };
  assert.equal((await post("/api/save", body)).status, 200);
  assert.match(universe.read(card.path), /name: Renamed/);
  assert.equal((await post("/api/save", body)).status, 409);
});

test("preview takes the unsaved draft into account without writing it", async () => {
  const path = "characters/odile-marsh.md", before = universe.read(path);
  const res = await post("/api/preview", { text: "zeppelin", path, edit: { fields: { keys: ["zeppelin"] }, body: "Short." } });
  const preview = (await res.json()) as Preview;
  assert.deepEqual(preview.hits.map((h) => h.path), [path]);
  assert.equal(preview.open?.rendered, "Short.");
  assert.equal(universe.read(path), before);
});

test("the page shows the version", async () => {
  const { version } = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
  const html = await (await fetch(`${base}/`)).text();
  assert.ok(html.includes(`>v${version}</span>`));
  assert.ok(!html.includes("{{"));
});

test("a request needs an existing world, and opening one makes it recent", async () => {
  const state = (root: string) => fetch(`${base}/api/state?opening`, { headers: { "X-World": encodeURIComponent(root) } });
  const recent = async () => ((await (await fetch(`${base}/api/home`)).json()) as Home).recent.map((w) => [w.name, w.root]);
  assert.equal((await state(tmpdir())).status, 404);
  assert.deepEqual(await recent(), []);
  assert.equal((await state(dir)).status, 200);
  assert.deepEqual(await recent(), [["Saltmere", dir]]);
});

test("other websites cannot reach the API", async () => {
  assert.equal((await post("/api/build", {}, { Origin: "http://evil.example" })).status, 403);
  assert.equal((await fetch(`${base}/api/build`, { method: "POST", body: "{}" })).status, 415);
  const status = await new Promise((done) =>
    request(`${base}/api/state`, { headers: { Host: "evil.example" } }, (r) => { r.resume(); done(r.statusCode); }).end());
  assert.equal(status, 403);
});

test("a change made on disk is announced", async () => {
  const reader = (await fetch(`${base}/api/events?world=${encodeURIComponent(dir)}`)).body!.getReader();
  const next = async () => new TextDecoder().decode((await reader.read()).value);
  await next(); // sent on connection
  writeFileSync(join(dir, "world", "characters", "new.md"), "---\nname: New\n---\n");
  assert.match(await next(), /change/);
  await reader.cancel();
});

test("a listed name works through an https tunnel, and only that one", async () => {
  const tunnel = createLoreServer(new RecentWorlds(join(dir, "recent.json")), { ...DEFAULTS, hosts: ["lore.example.com"] });
  await new Promise<void>((done) => tunnel.listen(0, "127.0.0.1", done));
  const { port } = tunnel.address() as { port: number };
  const status = (host: string, origin: string) => new Promise((done) => request({ port, host: "127.0.0.1", method: "POST", path: "/api/preview",
    headers: { Host: host, Origin: origin, "Content-Type": "application/json", ...world } }, (r) => { r.resume(); done(r.statusCode); }).end('{"text":""}'));
  assert.equal(await status("lore.example.com", "https://lore.example.com"), 200);
  assert.equal(await status("lore.example.com", "https://evil.example"), 403);
  assert.equal(await status("evil.example", "https://evil.example"), 403);
  assert.equal(await status("192.168.1.10:4545", "http://192.168.1.10:4545"), 200);
  tunnel.close();
  tunnel.closeAllConnections();
});
