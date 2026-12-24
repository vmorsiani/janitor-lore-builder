import { spawn } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { CardView, Preview, PreviewRequest, State } from "./api.js";
import { type Card, LoreError, parseCard, tokens } from "./core/card.js";
import { applyEdit, ConflictError, createCard, folders, moveCard, saveCard, trashCard } from "./core/edit.js";
import { build, render } from "./core/export.js";
import { idProblems } from "./core/ids.js";
import { importJson } from "./core/import.js";
import { lint } from "./core/lint.js";
import { simulate } from "./core/sim.js";
import { hash, type Universe } from "./core/universe.js";

const LIB = fileURLToPath(new URL(".", import.meta.url));
const WEB = join(LIB, "..", "web");
const STATIC: Record<string, [file: string, type: string]> = {
  "/": [join(WEB, "index.html"), "text/html"],
  "/style.css": [join(WEB, "style.css"), "text/css"],
  "/app.js": [join(LIB, "web", "app.js"), "text/javascript"],
};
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
  return { universe: universe.name, root: universe.root, maxTokens: universe.config().maxTokens, cards, invalid, folders: folders(universe) };
}

/** Checks and simulation, as if the open card's draft were saved. */
function preview(universe: Universe, { text, path, edit }: PreviewRequest): Preview {
  const { cards, invalid } = universe.load();
  const i = cards.findIndex((c) => c.rel === path);
  let open: Card | undefined = cards[i];
  if (open && edit) cards[i] = open = applyEdit(open, edit);
  const { changed, gone } = idProblems(cards, universe.knownIds());
  return {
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
  const files = [...universe.paths().map((p) => universe.file(p)), join(universe.root, "lore.yaml"), universe.ids, universe.out];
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

export function createLoreServer(universe: Universe) {
  const listeners = new Set<ServerResponse>();
  let last = "";
  const timer = setInterval(() => {
    if (!listeners.size) return;
    let now: string;
    try { now = signature(universe); } catch { return; } // a file vanished while listing: next tick
    if (now === last) return;
    last = now;
    for (const l of listeners) l.write("data: change\n\n");
  }, POLL_MS);

  const actions: Record<string, (b: any) => unknown> = {
    "/api/preview": (b) => preview(universe, b),
    "/api/save": (b) => { saveCard(universe, b.path, b.hash, b.edit); return {}; },
    "/api/move": (b) => ({ path: moveCard(universe, b.path, b.hash, b.dir) }),
    "/api/trash": (b) => ({ trashedTo: trashCard(universe, b.path, b.hash) }),
    "/api/create": (b) => ({ path: createCard(universe, b.name, b.dir) }),
    "/api/build": (b) => build(universe, b.acceptIds === true),
    "/api/import": (b) => importJson(universe, b.data, b.acceptIds === true),
  };

  async function handle(req: IncomingMessage, res: ServerResponse) {
    // Other websites open in the same browser must not reach the cards (DNS rebinding, cross-site requests).
    const host = req.headers.host ?? "";
    const { origin } = req.headers;
    if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host) || (origin && origin !== `http://${host}`)) {
      return send(res, 403, { error: "forbidden" });
    }
    const path = new URL(req.url ?? "/", "http://localhost").pathname;
    if (req.method === "POST" && Object.hasOwn(actions, path)) {
      if (!req.headers["content-type"]?.startsWith("application/json")) return send(res, 415, { error: "JSON expected" });
      return send(res, 200, actions[path]!(await readJson(req)));
    }
    if (req.method !== "GET") return send(res, 404, { error: "not found" });
    if (path === "/api/state") return send(res, 200, state(universe));
    if (path === "/api/events") {
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" });
      res.write("data: change\n\n");
      listeners.add(res);
      req.on("close", () => listeners.delete(res));
      return;
    }
    const page = Object.hasOwn(STATIC, path) ? STATIC[path] : undefined;
    if (!page || !existsSync(page[0])) return send(res, 404, { error: "not found" });
    res.writeHead(200, {
      "Content-Type": `${page[1]}; charset=utf-8`, "Cache-Control": "no-cache",
      "Content-Security-Policy": "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'",
    });
    res.end(readFileSync(page[0]));
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((e: Error) => {
      const status = e instanceof ConflictError ? 409 : e instanceof LoreError ? 400 : 500;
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

/** Whether the server already listening on this port is ours, editing the same universe. */
async function alreadyServing(universe: Universe, port: number): Promise<boolean> {
  try {
    const res = await fetch(`http://localhost:${port}/api/state`, { signal: AbortSignal.timeout(1000) });
    return ((await res.json()) as Partial<State>).root === universe.root;
  } catch { return false; }
}

export interface ServeOptions {
  openBrowser?: boolean;
  /** When the port is taken, reuse our own server if it is there, or else try the next ports. */
  tryNextPorts?: boolean;
}

export function serve(universe: Universe, port: number, options: ServeOptions = {}, attempts = 10) {
  const server = createLoreServer(universe);
  const announce = (p: number) => {
    const url = `http://localhost:${p}`;
    console.log(`\n  Lore editor: ${url}\n  Your cards:  ${universe.root}\n`);
    if (options.openBrowser) openInBrowser(url);
  };
  server.on("error", async (e: NodeJS.ErrnoException) => {
    server.emit("close"); // stops watching the files
    if (e.code !== "EADDRINUSE") { console.error(e.message); process.exit(1); }
    if (options.tryNextPorts && await alreadyServing(universe, port)) {
      announce(port);
      console.log("The editor was already running.");
    } else if (options.tryNextPorts && attempts > 1) serve(universe, port + 1, options, attempts - 1);
    else { console.error(`Port ${port} is already in use, try --port ${port + 1}`); process.exit(1); }
  });
  server.listen(port, "127.0.0.1", () => {
    announce((server.address() as { port: number }).port);
    console.log("Keep this window open while you work. To stop, close it or press Ctrl+C.");
  });
}
