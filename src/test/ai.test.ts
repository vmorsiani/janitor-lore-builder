import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import type { State, ToolSettings } from "../api.js";
import { aiContext, AiStore, suggestText } from "../core/ai.js";
import { DEFAULTS } from "../core/config.js";
import { Universe } from "../core/universe.js";
import { RecentWorlds } from "../core/worlds.js";
import { createLoreServer } from "../server.js";

const dir = mkdtempSync(join(tmpdir(), "lore-ai-")), file = join(dir, "ai.json"), store = new AiStore(file), KEY = "sk-secret-1";
cpSync(fileURLToPath(new URL("../../demo", import.meta.url)), dir, { recursive: true });
const universe = new Universe(dir), world = { "X-World": encodeURIComponent(dir) };

/** A provider that answers what the test tells it to, and keeps what it got. */
let answer: { status?: number; body: unknown } = { body: {} }, got: { url?: string; headers: IncomingHttpHeaders; body: any };
const says = (content: string, finish_reason = "stop") => ({ body: { choices: [{ message: { content }, finish_reason }] } });
const provider = createServer(async (req, res) => {
  let text = "";
  for await (const chunk of req) text += chunk;
  got = { url: req.url, headers: req.headers, body: text && JSON.parse(text) };
  res.writeHead(answer.status ?? 200, { Location: "/elsewhere" }).end(typeof answer.body === "string" ? answer.body : JSON.stringify(answer.body));
});
const server = createLoreServer(new RecentWorlds(join(dir, "recent.json")), DEFAULTS, { configFile: join(dir, "config.yaml"), ai: store });
const listen = async (s: Server) => {
  await new Promise<void>((done) => s.listen(0, "127.0.0.1", done));
  return `http://127.0.0.1:${(s.address() as { port: number }).port}`;
};
let url = "", base = "";
before(async () => { url = `${await listen(provider)}/v1`; base = await listen(server); });
after(() => {
  for (const s of [provider, server]) { s.close(); s.closeAllConnections(); }
  rmSync(dir, { recursive: true, force: true });
});
const post = (path: string, body: unknown, headers = {}) =>
  fetch(`${base}/api/${path}`, { method: "POST", headers: { "Content-Type": "application/json", ...world, ...headers }, body: JSON.stringify(body) });

test("the key never goes back to the page, nor to another provider", async () => {
  const state = async () => (await (await fetch(`${base}/api/state`, { headers: world })).json()) as State;
  assert.deepEqual((await state()).ai, { ready: false, canSetUp: true });
  const saved = await (await post("tool/ai", { provider: "other", url: `${url}/chat/completions`, key: ` ${KEY} `, model: "m" })).text();
  assert.ok(!saved.includes(KEY));
  assert.deepEqual([store.read().key, store.read().url], [KEY, url]);
  if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600);
  const { ai } = JSON.parse(saved) as ToolSettings;
  assert.deepEqual([ai.hasKey, ai.ready, (await state()).ai.ready], [true, true, true]);
  assert.equal(store.with({ provider: "other", url, model: "n" }).key, KEY);
  assert.equal(store.with({ provider: "other", url: "http://evil.example/v1", model: "n" }).key, "");
  assert.equal(store.with({ provider: "openrouter", model: "n" }).key, "");
  assert.equal(store.with({ provider: "other", url, model: "n", removeKey: true }).key, "");
  for (const wrong of ["", "ftp://a.example", "file:///etc/passwd", "http://u:p@a.example"]) assert.throws(() => store.with({ provider: "other", url: wrong }), /address/);
});

test("the settings can only be changed from this computer", async () => {
  for (const headers of [{ "X-Forwarded-For": "203.0.113.7" }, { "CF-Connecting-IP": "203.0.113.7" }]) {
    for (const path of ["tool/settings", "tool/ai", "tool/ai/test", "tool/ai/models", "tool/network"]) assert.equal((await post(path, {}, headers)).status, 403, path);
  }
  assert.equal(store.read().key, KEY);
  const { network } = (await (await post("tool/network", { listen: true, whitelist: ["192.168.1.20"] })).json()) as ToolSettings;
  assert.deepEqual([network.saved!.listen, network.saved!.whitelist, network.needsRestart], [true, ["192.168.1.20"], true]);
  assert.equal((await post("tool/network", { port: 0 })).status, 400);
});

test("the model gets the card, those that contain it and the world, with what is not saved", () => {
  const path = "factions/ferry-guild/ines-corran.md";
  const { names, text } = aiContext(universe, path, { fields: {}, body: "An unsaved text." });
  assert.deepEqual(names, ["Ines Corran", "Ferry Guild", "Saltmere"]);
  assert.match(text, /An unsaved text\./);
  assert.match(text, /has run the crossing/);
  assert.doesNotMatch(text, /Odile Marsh, 61/); // not a card around it
});

test("a suggestion is cleaned, keeps the lists, and writes nothing", async () => {
  const path = "factions/ferry-guild.md", before = universe.read(path);
  answer = says("<think>Hm.</think>\n```markdown\nA guild.\n```");
  const res = await post("ai/suggest", { path, idea: "Shorter" });
  assert.deepEqual(await res.json(), { text: "A guild.\n\n{{children}}", cut: false, outside: false });
  assert.equal(universe.read(path), before);
  assert.deepEqual([got.url, got.headers.authorization, got.body.model], ["/v1/chat/completions", `Bearer ${KEY}`, "m"]);
  assert.match(got.body.messages[0].content, /under 300 tokens/i);
  assert.match(got.body.messages[1].content, /Shorter$/);
  assert.equal((await post("ai/suggest", { path, idea: " " })).status, 400);
});

test("the text goes into the sections of the card", async () => {
  const path = "locations/harbor/drowned-bell.md", sections = "## Overview\n\n\n## Atmosphere\n\n\n## People\n\n\n## What happens here\n";
  const ask = async (body: string, reply: string) => { answer = says(reply); return suggestText(universe, store.read(), { path, edit: { fields: {}, body }, idea: "x" }); };
  const reply = "**Overview:**\nAn inn.\n\n### Atmosphere\nSmoke.\n\n## People\n\n## What happens here\nCards. People\npeople";
  const result = "## Overview\nAn inn.\n\n## Atmosphere\nSmoke.\n\n## What happens here\nCards. People\npeople";
  for (const body of ["", sections, `Some text.\n\n${sections}`]) {
    assert.deepEqual(await ask(body, reply), { text: result, cut: false, outside: false });
    assert.match(got.body.messages[1].content, /## Overview\n\(what it is.*\n## Atmosphere\n/);
  }
  assert.equal((await ask(sections, `An inn.\n\n${sections}`)).outside, true);
  assert.equal((await ask(`{{children}}\n\n${sections}`, reply)).text, `{{children}}\n\n${result}`);
  // Prose stays prose, and so does another heading.
  assert.deepEqual(await ask("Some text.", "**Overview**"), { text: "**Overview**", cut: false, outside: false });
  assert.doesNotMatch(got.body.messages[1].content, /The sections of its text/);
});

test("an error of the provider is explained, without the key", async () => {
  const ask = () => suggestText(universe, store.read(), { path: "characters/odile-marsh.md", idea: "x" });
  const cases: [typeof answer, RegExp][] = [
    [{ status: 401, body: { error: { message: `No user for ${KEY}` } } }, /refused the API key.*No user for …/],
    [{ status: 402, body: { error: { message: "x" } } }, /not enough credit/], [{ status: 429, body: "busy" }, /too many requests/],
    [{ body: { error: { code: 402, message: "x" } } }, /not enough credit/], [{ body: "<html>" }, /not answer as expected/],
    [says("", "length"), /no room left/], [says(""), /empty answer/],
    [{ status: 302, body: "" }, /Cannot reach/], // the key must not follow to another address
  ];
  for (const [next, message] of cases) { answer = next; await assert.rejects(ask, message); }
});

test("a file that is damaged only turns AI off", () => {
  const damaged = new AiStore(join(dir, "world.yaml"));
  assert.equal(damaged.view().ready, false);
  assert.ok(readFileSync(join(dir, "world.yaml"), "utf8"));
});
