/** Creating, finding and opening worlds. A folder is a world when it has a world.yaml. */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { parseDocument, stringify } from "yaml";
import { LoreError } from "./card.js";
import { createCard } from "./edit.js";
import { Universe, writeAtomic } from "./universe.js";

export interface WorldInfo {
  root: string;
  name: string;
  /** When a card or a setting last changed, in milliseconds. */
  lastEdited: number;
}

export interface Settings { name: string; maxTokens: number; genericKeys: string[] }

const worldFile = (name: string) => `${stringify({ name }).trimEnd()}
# Warn when an entry is longer than this (estimate: 4 characters = 1 token)
max_tokens: 300
# Words too common in this world to be used as a key or an exclusion
generic_keys: []
`;

/** The world's name as a folder name accepted by Windows, macOS and Linux. */
export function folderName(name: string): string {
  const clean = name.replace(/[<>:"/\\|?*\x00-\x1F]/g, " ").replace(/\s+/g, " ").replace(/^[. ]+|[. ]+$/g, "");
  return /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(clean) ? `${clean}_` : clean;
}

function checkFolder(path: unknown): string {
  if (typeof path !== "string" || !isAbsolute(path.trim())) throw new LoreError("Give the full path of a folder.");
  return path.trim();
}

/** Creates a world in its own new folder inside `parent`, with its settings and its world card. */
export function createWorld(name: string, parent: string): Universe {
  name = String(name ?? "").trim();
  const folder = folderName(name);
  if (!folder) throw new LoreError("Give the world a name.");
  const universe = new Universe(join(checkFolder(parent), folder));
  if (existsSync(universe.root) && (!statSync(universe.root).isDirectory() || readdirSync(universe.root).length)) {
    throw new LoreError(`${universe.root} already exists. Choose another name or folder.`);
  }
  mkdirSync(universe.world, { recursive: true });
  createCard(universe, { name, kind: "world" });
  writeAtomic(universe.settings, worldFile(name)); // last: the folder is a world once it is complete
  return universe;
}

const hasCards = (path: string) => new Universe(path).paths().length > 0;

export type Opened = { root: string } | { needsWorldFile: true; suggestedName: string };

/** Opens a world. A folder with cards but no world.yaml gets one when `newName` is given. */
export function openWorld(path: string, newName?: string): Opened {
  const universe = new Universe(checkFolder(path));
  if (!existsSync(universe.root)) throw new LoreError(`Folder not found: ${universe.root}`);
  if (universe.exists()) return { root: universe.root };
  if (!hasCards(universe.root)) throw new LoreError(`${universe.root} is not a world: it has no world.yaml.`);
  if (!newName?.trim()) {
    return { needsWorldFile: true, suggestedName: universe.load().cards.find((c) => c.isWorld)?.name ?? universe.name };
  }
  writeAtomic(universe.settings, worldFile(newName.trim()));
  return { root: universe.root };
}

/** Changes world.yaml, keeping its comments and any other field. */
export function saveSettings(universe: Universe, { name, maxTokens, genericKeys }: Settings) {
  if (typeof name !== "string" || !name.trim()) throw new LoreError("Give the world a name.");
  if (!Number.isInteger(maxTokens) || maxTokens < 1) throw new LoreError("The token limit must be a whole number above 0.");
  if (!Array.isArray(genericKeys) || genericKeys.some((k) => typeof k !== "string")) throw new LoreError("Invalid generic keys.");
  universe.config(); // refuses to touch an unreadable file
  const doc = parseDocument(readFileSync(universe.settings, "utf8"));
  if (!doc.contents) doc.contents = doc.createNode({}) as never;
  doc.set("name", name.trim());
  doc.set("max_tokens", maxTokens);
  doc.set("generic_keys", doc.createNode(genericKeys, { flow: true }));
  writeAtomic(universe.settings, doc.toString({ lineWidth: 0 }));
}

export function worldInfo(root: string): WorldInfo {
  const universe = new Universe(root);
  const files = [universe.settings, ...universe.paths().map((p) => universe.file(p))];
  return { root: universe.root, name: universe.name, lastEdited: Math.max(...files.map((f) => statSync(f).mtimeMs)) };
}

export interface FolderList {
  path: string;
  /** null at the top. On Windows, "" lists the drives. */
  parent: string | null;
  folders: { name: string; path: string; kind: "world" | "cards" | "folder" }[];
}

const isFolder = (path: string) => { try { return statSync(path).isDirectory(); } catch { return false; } };

/** Lists the folders inside a folder, for the folder picker of the page. */
export function listFolder(path?: string): FolderList {
  if (path === "" && process.platform === "win32") {
    const drives = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"].map((d) => `${d}:\\`).filter((d) => existsSync(d));
    return { path: "", parent: null, folders: drives.map((d) => ({ name: d, path: d, kind: "folder" })) };
  }
  let dir = path ? checkFolder(path) : homedir();
  while (!isFolder(dir) && dirname(dir) !== dir) dir = dirname(dir); // e.g. the default folder, before its first world
  let names: string[];
  try { names = readdirSync(dir); }
  catch { throw new LoreError(`${dir} cannot be read.`); }
  const folders = names.filter((n) => !n.startsWith(".") && isFolder(join(dir, n)))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }))
    .map((name) => {
      const full = join(dir, name);
      const kind = new Universe(full).exists() ? "world" as const
        : isFolder(join(full, "world")) && hasCards(full) ? "cards" as const : "folder" as const;
      return { name, path: full, kind };
    });
  const up = dirname(dir);
  return { path: dir, parent: up !== dir ? up : process.platform === "win32" ? "" : null, folders };
}

const MAX_RECENT = 10;

/** The worlds opened lately, kept in a small file in the user's home folder. */
export class RecentWorlds {
  constructor(private readonly file = join(homedir(), ".lore-builder.json")) {}

  private paths(): string[] {
    try {
      const { recent } = JSON.parse(readFileSync(this.file, "utf8"));
      return Array.isArray(recent) ? recent.filter((p) => typeof p === "string") : [];
    } catch { return []; } // missing or damaged: start again
  }

  add(root: string) {
    const recent = [root, ...this.paths().filter((p) => p !== root)].slice(0, MAX_RECENT);
    writeAtomic(this.file, JSON.stringify({ recent }, null, 2) + "\n");
  }

  /** Latest first. Worlds that were moved or deleted are left out. */
  list(): WorldInfo[] {
    return this.paths().flatMap((p) => {
      try { return new Universe(p).exists() ? [worldInfo(p)] : []; }
      catch { return []; }
    });
  }
}

export const defaultFolder = () => join(homedir(), "Lore worlds");
