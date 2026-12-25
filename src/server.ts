import { spawn } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { type CardView, type Home, type Preview, type PreviewRequest, type State, WORLD_HEADER } from "./api.js";
import { backUp, listBackups, restoreBackup } from "./core/backup.js";
import { botFiles, createBot, imagePath, listBots, removeBot, restoreBot, saveBot, setBotImage } from "./core/bots.js";
import { type Card, LoreError, parseCard, tokens } from "./core/card.js";
import { addMissingLists, addSection, applyEdit, ConflictError, createCard, createMissingCard, createWorldCard, moveCard, removeCard, removeSection, saveCard, sections } from "./core/edit.js";
import { build, ordered, render } from "./core/export.js";
import { buildSillyTavern, exportBot } from "./core/sillytavern.js";
import { idProblems } from "./core/ids.js";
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
  "/core/names.js": [join(LIB, "core", "names.js"), "text/javascript"],
};
const { version } = JSON.parse(readFileSync(join(LIB, "..", "package.json"), "utf8")) as { version: string };
const MAX_BODY = 20_000_000;
const POLL_MS = 1000;

function state(universe: Universe): State {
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
  const { name, maxTokens, genericKeys } = universe.config();
  return { name, root: universe.root, maxTokens, genericKeys: [...genericKeys], cards, invalid, sections: sections(universe), trash: listTrash(universe), bots, invalidBots };
}

/** Checks and simulation, as if the open card's draft were saved. */
function preview(universe: Universe, { text, path, edit }: PreviewRequest): Preview {
  const { cards, invalid } = universe.load();
  const i = cards.findIndex((c) => c.rel === path);
  let open: Card | undefined = cards[i];
  if (open && edit) cards[i] = open = applyEdit(open, edit);
  const { changed, gone } = idProblems(cards, universe.knownIds());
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

export function createLoreServer(recent = new RecentWorlds()) {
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

  const home = (): Home => ({ app: "lore-builder", version, recent: recent.list(), defaultFolder: defaultFolder(), separator: sep });

  /** Actions that need no open world. */
  const actions: Record<string, (b: any) => unknown> = {
    "/api/folder": (b) => listFolder(b.path),
    "/api/world/create": (b) => ({ root: createWorld(b.name, b.folder).root }),
    "/api/world/demo": () => ({ root: openDemo() }),
    "/api/world/open": (b) => openWorld(b.path, b.newName),
  };
  const worldActions: Record<string, (universe: Universe, b: any) => unknown> = {
    "/api/preview": preview,
    "/api/save": (u, b) => saveCard(u, b.path, b.hash, b.edit),
    "/api/move": (u, b) => moveCard(u, b.path, b.hash, b.to),
    "/api/remove": (u, b) => removeCard(u, b.path, b.hash, b.insideTo),
    "/api/restore": (u, b) => ({ path: restoreCard(u, b.file, b.withInside === true) }),
    "/api/empty-trash": (u) => { emptyTrash(u); return {}; },
    "/api/section/add": (u, b) => { addSection(u, b.dir); return {}; },
    "/api/section/remove": (u, b) => { removeSection(u, b.dir); return {}; },
    "/api/create": (u, b) => ({ path: createCard(u, b) }),
    "/api/create/world": (u, b) => ({ path: createWorldCard(u, b.name) }),
    "/api/create/missing": (u, b) => ({ path: createMissingCard(u, b.path) }),
    "/api/build": (u, b) => build(u, b.acceptIds === true),
    "/api/build/sillytavern": (u, b) => buildSillyTavern(u, b.chain === true),
    "/api/import": (u, b) => importJson(u, b.data, { acceptIds: b.acceptIds === true, keep: b.keep, skipTrashed: b.skipTrashed === true }),
    "/api/bot/create": (u, b) => ({ file: createBot(u, b.name, b.card) }),
    "/api/bot/save": (u, b) => ({ hash: saveBot(u, b.file, b.hash, b.fields) }),
    "/api/bot/image": (u, b) => { setBotImage(u, b.file, b.png); return {}; },
    "/api/bot/remove": (u, b) => { removeBot(u, b.file, b.hash); return {}; },
    "/api/bot/restore": (u, b) => ({ file: restoreBot(u, b.file) }),
    "/api/bot/export": (u, b) => exportBot(u, b.file, b.withLorebook === true, b.chain === true),
    "/api/backup": (u) => ({ folder: backUp(u) }),
    "/api/backups": (u) => listBackups(u),
    "/api/backup/restore": (u, b) => ({ folder: restoreBackup(u, b.name) }),
    "/api/settings": (u, b) => { saveSettings(u, b); return {}; },
  };

  async function handle(req: IncomingMessage, res: ServerResponse) {
    // Other websites open in the same browser must not reach the cards (DNS rebinding, cross-site requests).
    const host = req.headers.host ?? "";
    const { origin } = req.headers;
    if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host) || (origin && origin !== `http://${host}`)) {
      return send(res, 403, { error: "forbidden" });
    }
    const { pathname: path, searchParams } = new URL(req.url ?? "/", "http://localhost");
    if (req.method === "POST" && (Object.hasOwn(actions, path) || Object.hasOwn(worldActions, path))) {
      if (!req.headers["content-type"]?.startsWith("application/json")) return send(res, 415, { error: "JSON expected" });
      const body = await readJson(req);
      if (Object.hasOwn(actions, path)) return send(res, 200, actions[path]!(body));
      return send(res, 200, worldActions[path]!(worldOf(req.headers[WORLD_HEADER]), body));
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
      const result = state(universe);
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
async function alreadyRunning(port: number): Promise<boolean> {
  try {
    const res = await fetch(`http://localhost:${port}/api/home`, { signal: AbortSignal.timeout(1000) });
    const other = (await res.json()) as Partial<Home>;
    return other.app === "lore-builder" && other.version === version;
  } catch { return false; }
}

const PORTS_TO_TRY = 10;

/** Starts the editor on `universe`, or else on the last world used, or else on the start screen. */
export function start(universe: Universe | undefined, port: number, openBrowser: boolean, lastPort = port + PORTS_TO_TRY) {
  const recent = new RecentWorlds(), server = createLoreServer(recent);
  const root = universe?.root ?? recent.list()[0]?.root;
  const announce = (p: number) => {
    console.log(`\n  Lore Builder ${version}\n  Address: http://localhost:${p}\n${root ? `  World:   ${root}\n` : ""}`);
    if (openBrowser) openInBrowser(`http://localhost:${p}/${root ? `?world=${encodeURIComponent(root)}` : ""}`);
  };
  server.on("error", async (e: NodeJS.ErrnoException) => {
    server.emit("close"); // stops watching the files
    if (e.code !== "EADDRINUSE") { console.error(e.message); process.exit(1); }
    if (await alreadyRunning(port)) {
      announce(port);
      console.log("It was already running.");
    } else if (port < lastPort) start(universe, port + 1, openBrowser, lastPort);
    else { console.error(`Ports up to ${port} are already in use, try --port with another one.`); process.exit(1); }
  });
  server.listen(port, "127.0.0.1", () => {
    announce((server.address() as { port: number }).port);
    console.log("Keep this window open while you work. To stop, close it or press Ctrl+C.");
  });
}
