import { spawn } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { isIP } from "node:net";
import { networkInterfaces } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { type CardView, type Home, type Preview, type PreviewRequest, type State, type ToolSettings, WORLD_HEADER } from "./api.js";
import { aiContext, AiStore, listModels, suggestText, testAi } from "./core/ai.js";
import { backUp, listBackups, restoreBackup } from "./core/backup.js";
import { botFiles, createBot, imagePath, listBots, removeBot, restoreBot, saveBot, setBotImage } from "./core/bots.js";
import { type Card, LoreError, parseCard, sameValue, tokens } from "./core/card.js";
import { deleteWorld, restoreWorld } from "./core/deleted.js";
import { addMissingLists, addSection, applyEdit, ConflictError, createCard, createMissingCard, createWorldCard, moveCard, removeCard, removeSection, saveCard, sections } from "./core/edit.js";
import { type Config, DEFAULTS, deviceFilter, parseConfig, saveConfig } from "./core/config.js";
import { build, ordered, render } from "./core/export.js";
import { buildSillyTavern, exportBot } from "./core/sillytavern.js";
import { downloadWorld } from "./core/download.js";
import { Publisher } from "./core/publish.js";
import { cardFromBot } from "./core/bot-cards.js";
import { acceptGone, idProblems } from "./core/ids.js";
import { importJson } from "./core/import.js";
import { lint } from "./core/lint.js";
import { simulate } from "./core/sim.js";
import { emptyTrash, listTrash, restoreCard } from "./core/trash.js";
import { hash, Universe } from "./core/universe.js";
import { upgrade } from "./core/upgrade.js";
import { createWorld, defaultFolder, listFolder, openDemo, openWorld, RecentWorlds, saveSettings } from "./core/worlds.js";

const LIB = fileURLToPath(new URL(".", import.meta.url));
const WEB = join(LIB, "..", "web");
const STATIC: Record<string, [file: string, type: string]> = {
  "/": [join(WEB, "index.html"), "text/html"],
  "/style.css": [join(WEB, "style.css"), "text/css"],
  "/app.js": [join(LIB, "web", "app.js"), "text/javascript"],
  // imported by app.js
  "/core/diff.js": [join(LIB, "core", "diff.js"), "text/javascript"],
  "/core/sections.js": [join(LIB, "core", "sections.js"), "text/javascript"],
  "/core/tree.js": [join(LIB, "core", "tree.js"), "text/javascript"],
  "/core/bot-fields.js": [join(LIB, "core", "bot-fields.js"), "text/javascript"],
  "/core/mentions.js": [join(LIB, "core", "mentions.js"), "text/javascript"],
  "/core/languages.js": [join(LIB, "core", "languages.js"), "text/javascript"],
  "/core/names.js": [join(LIB, "core", "names.js"), "text/javascript"],
};
const { version } = JSON.parse(readFileSync(join(LIB, "..", "package.json"), "utf8")) as { version: string };
const MAX_BODY = 20_000_000;
const POLL_MS = 1000;

function state(universe: Universe): Omit<State, "ai" | "git"> {
  const cards: CardView[] = [], invalid: State["invalid"] = [];
  for (const path of universe.paths()) {
    const text = universe.read(path);
    try {
      const c = parseCard(path, text);
      cards.push({ path, hash: hash(text), name: c.name, meta: c.meta, body: c.body, folderTags: c.folderTags });
    } catch (e) {
      if (!(e instanceof LoreError)) throw e;
      invalid.push({ path, message: e.message });
    }
  }
  const { bots, invalid: invalidBots } = listBots(universe);
  const { name, maxTokens, ownMaxTokens, genericKeys, language } = universe.config();
  return { name, root: universe.root, maxTokens, ...(ownMaxTokens !== undefined && { ownMaxTokens }), defaultMaxTokens: Universe.defaultMaxTokens, genericKeys: [...genericKeys], ...(language && { language }), cards, invalid, sections: sections(universe), trash: listTrash(universe), bots, invalidBots };
}

/** Checks and simulation, as if the open card's draft were saved. */
function preview(universe: Universe, { text, path, edit }: PreviewRequest): Preview {
  const { cards, invalid } = universe.load();
  const i = cards.findIndex((c) => c.rel === path);
  let open: Card | undefined = cards[i];
  if (open && edit) cards[i] = open = applyEdit(open, edit);
  const { changed, gone } = idProblems(cards, universe.knownIds(), invalid.map((p) => p.path));
  const entries = ordered(cards);
  return {
    entries: entries.length,
    tokens: entries.reduce((sum, c) => sum + tokens(render(c, cards)), 0),
    problems: [
      ...invalid.map((p) => ({ level: "error" as const, ...p })),
      ...changed, ...gone, ...lint(cards, universe.config()),
    ].sort((a, b) => Number(b.level === "error") - Number(a.level === "error")),
    ...(text.trim() ? simulate(text, cards) : { hits: [], total: 0 }),
    ...(open && { open: { rendered: render(open, cards), tokens: tokens(render(open, cards)) } }),
  };
}

/** Changes whenever a file the page depends on is added, removed or modified. */
function signature(universe: Universe): string {
  const files = [...universe.paths().map((p) => universe.file(p)), universe.settings, universe.ids, universe.out, universe.trash, universe.world,
    ...botFiles(universe).flatMap((f) => [join(universe.bots, f), imagePath(universe, f)]), universe.bots];
  return files.map((f) => {
    const s = statSync(f, { throwIfNoEntry: false });
    return s ? `${f}:${s.mtimeMs}:${s.size}` : f;
  }).join("\n");
}

async function readJson(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new LoreError("request too large");
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { throw new LoreError("invalid JSON"); }
}

function send(res: ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify(data));
}

/** The world a request is about is no longer there. */
class NoWorldError extends LoreError {}

function worldOf(encoded: unknown): Universe {
  let root = "";
  try { root = decodeURIComponent(String(encoded ?? "")); } catch { /* handled below */ }
  const universe = new Universe(root);
  if (!root || !universe.exists()) throw new NoWorldError(`No world in ${root || "this request"}`);
  return universe;
}

/** Refuses a request, with a message a person can read in the browser. */
function refuse(req: IncomingMessage, res: ServerResponse, message: string) {
  if (req.url?.startsWith("/api/")) return send(res, 403, { error: message });
  res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  res.end(`Lore Builder\n\n${message}\n`);
}

/** Where the settings of the tool are. */
export interface Files { configFile: string; ai?: AiStore; publisher?: Publisher }

export function createLoreServer(recent = new RecentWorlds(), startConfig: Config = DEFAULTS, { configFile, ai = new AiStore(), publisher = new Publisher() }: Files = { configFile: "config.yaml" }) {
  const config = { ...startConfig };
  Universe.defaultMaxTokens = config.max_tokens;
  const isAllowed = deviceFilter(config), refused = new Set<string>();
  const listeners = new Map<ServerResponse, { universe: Universe; last: string }>();
  const timer = setInterval(() => {
    for (const [res, watched] of listeners) {
      let now: string;
      try { now = signature(watched.universe); } catch { continue; } // a file vanished while listing: next tick
      if (now === watched.last) continue;
      watched.last = now;
      res.write("data: change\n\n");
    }
  }, POLL_MS);

  const gitOf = ({ root }: Universe): State["git"] => { const ownRepo = publisher.ownRepo(root); return { repo: ownRepo || config.git_repo, ownRepo }; };
  const home = (): Home => ({ app: "lore-builder", version, recent: recent.list(), deleted: recent.deleted().map((d) => ({ ...d, name: new Universe(d.folder).name })), defaultFolder: defaultFolder(), separator: sep });

  const settings = (): ToolSettings => {
    const network: ToolSettings["network"] = { file: resolve(configFile), needsRestart: false, addresses: ownAddresses(), refused: [...refused] };
    try {
      network.saved = existsSync(configFile) ? parseConfig(readFileSync(configFile, "utf8")).config : config;
      network.needsRestart = !sameValue(network.saved, config);
    } catch (e) { network.error = (e as Error).message; }
    return { ai: ai.view(), cards: { maxTokens: config.max_tokens }, git: { repo: config.git_repo }, network };
  };
  /** Only from this computer: another device must not read or change the settings of the tool, nor choose where the key goes. */
  const ownActions: Record<string, (b: any, signal: AbortSignal) => unknown> = {
    "/api/tool/settings": settings,
    "/api/tool/ai": (b) => { ai.save(b); return settings(); },
    "/api/tool/ai/test": async (b) => { await testAi(ai.with(b)); return {}; },
    "/api/tool/ai/models": (b) => listModels(ai.with(b)),
    "/api/tool/folder": ({ of }) => { openInBrowser(dirname(resolve(of === "ai" ? ai.view().file : configFile))); return {}; },
    // The limit applies at once, unlike the network.
    "/api/tool/cards": ({ maxTokens }) => {
      Universe.defaultMaxTokens = config.max_tokens = saveConfig(configFile, { max_tokens: maxTokens }).max_tokens;
      return settings();
    },
    "/api/tool/git": ({ repo }) => { config.git_repo = saveConfig(configFile, { git_repo: String(repo ?? "") }).git_repo; return settings(); },
    "/api/tool/network": ({ listen, address, port, whitelist, hosts }) => { saveConfig(configFile, { listen, address, port, whitelist, hosts }); return settings(); },
  };

  /** On a world, but also only from this computer: they use its sign-in, and what is published cannot be taken back. */
  const ownWorldActions: Record<string, (universe: Universe, b: any, signal: AbortSignal) => unknown> = {
    "/api/publish/plan": (u, b, signal) => publisher.plan(u, config.git_repo, b, signal),
    "/api/publish": (u, b) => publisher.publish(u, config.git_repo, b.options ?? {}, b.id, b.note),
    "/api/publish/repo": (u, b) => { publisher.setOwnRepo(u.root, b.repo); return {}; },
  };
  /** A new world has nothing to do with the one that was in its folder before. */
  const fresh = (root: string) => { publisher.forget(root); return { root }; };

  /** Actions that need no open world. */
  const actions: Record<string, (b: any) => unknown> = {
    "/api/folder": (b) => listFolder(b.path),
    "/api/world/create": (b) => fresh(createWorld(b.name, b.folder).root),
    "/api/world/demo": () => ({ root: openDemo() }),
    "/api/world/open": (b) => openWorld(b.path, b.newName),
    "/api/world/download": async (b) => {
      const got = await downloadWorld(b.link, typeof b.folder === "string" ? b.folder : undefined);
      return "root" in got ? fresh(got.root) : got;
    },
    "/api/world/restore": (b) => ({ root: restoreWorld(b.folder, recent) }),
  };
  const worldActions: Record<string, (universe: Universe, b: any, signal: AbortSignal) => unknown> = {
    "/api/ai/context": (u, b) => aiContext(u, b),
    "/api/ai/suggest": (u, b, signal) => suggestText(u, ai.read(), b, signal),
    "/api/preview": preview,
    "/api/save": (u, b) => saveCard(u, b.path, b.hash, b.edit),
    "/api/move": (u, b) => moveCard(u, b.path, b.hash, b.to),
    "/api/remove": (u, b) => removeCard(u, b.path, b.hash, b.insideTo),
    "/api/restore": (u, b) => ({ path: restoreCard(u, b.file, b.withInside === true) }),
    "/api/gone/accept": (u, b) => { acceptGone(u, b.id); return {}; },
    "/api/empty-trash": (u) => { emptyTrash(u); return {}; },
    "/api/section/add": (u, b) => { addSection(u, b.dir); return {}; },
    "/api/section/remove": (u, b) => { removeSection(u, b.dir); return {}; },
    "/api/create": (u, { name, to, type }) => ({ path: createCard(u, { name, to, type }) }),
    "/api/create/world": (u, b) => ({ path: createWorldCard(u, b.name) }),
    "/api/create/missing": (u, b) => ({ path: createMissingCard(u, b.path) }),
    "/api/build": (u, b) => build(u, b.acceptIds === true),
    "/api/build/sillytavern": (u, b) => buildSillyTavern(u, b.chain === true),
    "/api/import": (u, b) => importJson(u, b.data, { acceptIds: b.acceptIds === true, keep: b.keep, skipTrashed: b.skipTrashed === true }),
    "/api/bot/create": (u, b) => ({ file: createBot(u, b.name, b.card) }),
    "/api/bot/card": (u, b) => ({ path: cardFromBot(u, b.file, typeof b.trashed === "string" ? b.trashed : undefined) }),
    "/api/bot/save": (u, b) => ({ hash: saveBot(u, b.file, b.hash, b.fields) }),
    "/api/bot/image": (u, b) => { setBotImage(u, b.file, b.png); return {}; },
    "/api/bot/remove": (u, b) => { removeBot(u, b.file, b.hash); return {}; },
    "/api/bot/restore": (u, b) => ({ file: restoreBot(u, b.file) }),
    "/api/bot/export": (u, b) => exportBot(u, b.file, b.withLorebook === true, b.chain === true, typeof b.ownCard === "string" ? b.ownCard : undefined),
    "/api/backup": (u) => ({ folder: backUp(u) }),
    "/api/backups": (u) => listBackups(u),
    "/api/backup/restore": (u, b) => ({ folder: restoreBackup(u, b.name) }),
    "/api/world/delete": (u, b) => deleteWorld(u, b.name, recent),
    "/api/settings": (u, b) => { saveSettings(u, b); return {}; },
  };

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const { remoteAddress, localAddress } = req.socket;
    if (!isAllowed(remoteAddress, localAddress)) {
      const ip = (remoteAddress ?? "").replace(/^::ffff:/, "");
      if (!refused.has(ip) && refused.size < 100) {
        refused.add(ip);
        console.log(`Refused a device: ${ip} (to allow it, open Settings, then Network, and start again)`);
      }
      return refuse(req, res, `This device is not allowed. Its address is ${ip}\nTo allow it, on the computer that runs Lore Builder, open Settings in the menu at the top left, then Network. Add this address, and start Lore Builder again.`);
    }
    // Other websites open in the same browser must not reach the cards (DNS rebinding, cross-site requests).
    // Rebinding needs a name, so an IP address is safe.
    const host = (req.headers.host ?? "").toLowerCase(), name = host.replace(/:\d+$/, "");
    if (name !== "localhost" && !isIP(name.replace(/^\[(.*)\]$/, "$1")) && !config.hosts.includes(name)) {
      return refuse(req, res, "This name is not allowed. To open Lore Builder under it, add it in Settings, Network, Advanced, on the computer that runs it, and start it again.");
    }
    const { origin } = req.headers;
    // A tunnel answers in https and passes the request on in http.
    if (origin && origin !== `http://${host}` && !(config.hosts.includes(name) && origin === `https://${host}`)) return refuse(req, res, "forbidden");
    const { pathname: path, searchParams } = new URL(req.url ?? "/", "http://localhost");
    // Through a tunnel or a proxy, every visitor looks like this computer.
    const isHere = !config.hosts.includes(name) && !req.headers["x-forwarded-for"] && !req.headers.forwarded && !req.headers["cf-connecting-ip"]
      && deviceFilter(DEFAULTS)(remoteAddress, localAddress);
    if (req.method === "POST" && [actions, worldActions, ownActions, ownWorldActions].some((all) => Object.hasOwn(all, path))) {
      if (!req.headers["content-type"]?.startsWith("application/json")) return send(res, 415, { error: "JSON expected" });
      const isOwn = Object.hasOwn(ownActions, path), isOwnWorld = Object.hasOwn(ownWorldActions, path);
      if (isOwnWorld && !isHere) return send(res, 403, { error: "A world can only be published from the computer that runs Lore Builder." });
      if (isOwn && !isHere) return send(res, 403, { error: "The settings can only be changed on the computer that runs Lore Builder." });
      const body = await readJson(req), closed = new AbortController();
      res.on("close", () => closed.abort());
      return send(res, 200, await (isOwn ? ownActions[path]!(body, closed.signal) : Object.hasOwn(actions, path) ? actions[path]!(body)
        : (isOwnWorld ? ownWorldActions : worldActions)[path]!(worldOf(req.headers[WORLD_HEADER]), body, closed.signal)));
    }
    if (req.method !== "GET") return send(res, 404, { error: "not found" });
    if (path === "/api/home") return send(res, 200, home());
    if (path === "/api/state") {
      const universe = worldOf(req.headers[WORLD_HEADER]);
      let backup: string | undefined;
      if (searchParams.has("opening")) {
        backup = upgrade(universe);
        addMissingLists(universe);
        recent.add(universe.root);
      }
      const result: State = { ...state(universe), ai: { ready: ai.view().ready, canSetUp: isHere }, git: gitOf(universe) };
      return send(res, 200, backup ? { ...result, backup } : result);
    }
    if (path === "/api/bot/image") { // shown by an <img>, which cannot send a header
      const image = imagePath(worldOf(encodeURIComponent(searchParams.get("world") ?? "")), searchParams.get("file") ?? "");
      if (!existsSync(image)) return send(res, 404, { error: "not found" });
      res.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff" });
      return void res.end(readFileSync(image));
    }
    if (path === "/api/events") {
      const universe = worldOf(encodeURIComponent(searchParams.get("world") ?? ""));
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" });
      res.write("data: change\n\n");
      listeners.set(res, { universe, last: signature(universe) });
      req.on("close", () => listeners.delete(res));
      return;
    }
    const page = Object.hasOwn(STATIC, path) ? STATIC[path] : undefined;
    if (!page || !existsSync(page[0])) return send(res, 404, { error: "not found" });
    res.writeHead(200, {
      "Content-Type": `${page[1]}; charset=utf-8`, "Cache-Control": "no-cache",
      "Content-Security-Policy": "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'",
    });
    const content = readFileSync(page[0]);
    // Written by the server, so that a screenshot shows it even if the page itself is broken.
    res.end(path === "/" ? content.toString().replace("{{version}}", version) : content);
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((e: Error) => {
      const status = e instanceof ConflictError ? 409 : e instanceof NoWorldError ? 404 : e instanceof LoreError ? 400 : 500;
      if (status === 500) console.error(e);
      if (!res.headersSent) send(res, status, { error: e.message });
    });
  });
  server.on("close", () => clearInterval(timer));
  return server;
}

function openInBrowser(url: string) {
  const [command, ...args] = process.platform === "win32" ? ["explorer.exe", url]
    : process.platform === "darwin" ? ["open", url] : ["xdg-open", url];
  // On failure the address is still printed in the window.
  spawn(command!, args, { stdio: "ignore", detached: true }).on("error", () => {}).unref();
}

/** Whether this same version already runs on the port: any world can then be opened there. */
async function alreadyRunning(address: string, port: number): Promise<boolean> {
  try {
    const res = await fetch(`http://${address}:${port}/api/home`, { signal: AbortSignal.timeout(1000) });
    const other = (await res.json()) as Partial<Home>;
    return other.app === "lore-builder" && other.version === version;
  } catch { return false; }
}

const PORTS_TO_TRY = 10;

/** The addresses of this computer on its networks, without those of virtual machines and containers. */
const ownAddresses = () => Object.entries(networkInterfaces())
  .filter(([name]) => !/^(docker|br-|veth|virbr|vEthernet)/.test(name))
  .flatMap(([, list]) => list ?? []).filter((a) => !a.internal && a.family === "IPv4").map((a) => a.address);

const inUrl = (ip: string) => isIP(ip) === 6 ? `[${ip}]` : ip;

/** Starts the editor on `universe`, or else on the last world used, or else on the start screen. */
export function start(universe: Universe | undefined, config: Config, port: number, openBrowser: boolean, files: Files, lastPort = port + PORTS_TO_TRY) {
  const recent = new RecentWorlds(), server = createLoreServer(recent, config, files);
  const root = universe?.root ?? recent.list()[0]?.root;
  const address = config.listen ? config.address : "127.0.0.1", everywhere = address === "0.0.0.0" || address === "::";
  // Listening on one network only, the editor does not answer on localhost.
  const here = everywhere || address === "127.0.0.1" ? "localhost" : inUrl(address);
  const announce = (p: number) => {
    console.log(`\n  Lore Builder ${version}\n  Address: http://${here}:${p}\n${root ? `  World:   ${root}\n` : ""}  Settings: ${resolve(files.configFile)}\n`);
    if (openBrowser) openInBrowser(`http://${here}:${p}/${root ? `?world=${encodeURIComponent(root)}` : ""}`);
  };
  const announceNetwork = (p: number) => {
    const urls = (everywhere ? ownAddresses() : [inUrl(address)]).map((ip) => `http://${ip}:${p}`);
    console.log(`On another device, open ${urls.join(" or ") || "the address of this computer"}`);
    console.log(config.whitelist.length ? `Allowed devices: ${config.whitelist.join(", ")}\n`
      : "No device is allowed yet, so every other one is refused. It will show its address, to add in Settings, then Network.\n");
  };
  server.on("error", async (e: NodeJS.ErrnoException) => {
    server.emit("close"); // stops watching the files
    if (e.code === "EADDRNOTAVAIL") { console.error(`${address} is not an address of this computer: change address in ${files.configFile}.`); process.exit(1); }
    if (e.code !== "EADDRINUSE") { console.error(e.message); process.exit(1); }
    if (await alreadyRunning(here, port)) {
      announce(port);
      console.log("It was already running. If you changed its settings, stop it in its own window, then start it again.");
    } else if (port < lastPort) start(universe, config, port + 1, openBrowser, files, lastPort);
    else { console.error(`Ports up to ${port} are already in use, try another one: port in ${files.configFile}.`); process.exit(1); }
  });
  server.listen(port, address, () => {
    const { port: actual } = server.address() as { port: number };
    announce(actual);
    if (config.listen) announceNetwork(actual);
    console.log("Keep this window open while you work. To stop, close it or press Ctrl+C.");
  });
}
