import assert from "node:assert/strict";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import type { Preview, State } from "../api.js";
import { Universe } from "../core/universe.js";
import { createLoreServer } from "../server.js";

const dir = mkdtempSync(join(tmpdir(), "lore-server-"));
cpSync(fileURLToPath(new URL("../../demo/world", import.meta.url)), join(dir, "world"), { recursive: true });
const universe = new Universe(dir), server = createLoreServer(universe);
let base = "";

before(async () => {
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
after(() => { server.close(); server.closeAllConnections(); rmSync(dir, { recursive: true, force: true }); });

const post = (path: string, body: unknown, headers = {}) =>
  fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
const getState = async () => (await (await fetch(`${base}/api/state`)).json()) as State;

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

test("other websites cannot reach the API", async () => {
  assert.equal((await post("/api/build", {}, { Origin: "http://evil.example" })).status, 403);
  assert.equal((await fetch(`${base}/api/build`, { method: "POST", body: "{}" })).status, 415);
  const status = await new Promise((done) =>
    request(`${base}/api/state`, { headers: { Host: "evil.example" } }, (r) => { r.resume(); done(r.statusCode); }).end());
  assert.equal(status, 403);
});

test("a change made on disk is announced", async () => {
  const reader = (await fetch(`${base}/api/events`)).body!.getReader();
  const next = async () => new TextDecoder().decode((await reader.read()).value);
  await next(); // sent on connection
  await next(); // first poll
  writeFileSync(join(dir, "world", "characters", "new.md"), "---\nname: New\n---\n");
  assert.match(await next(), /change/);
  await reader.cancel();
});
