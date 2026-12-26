/** Creating, finding and opening worlds. A folder is a world when it has a world.yaml. */
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseDocument, stringify } from "yaml";
import { botFiles } from "./bots.js";
import { LoreError } from "./card.js";
import { createWorldCard } from "./edit.js";
import { languageIn } from "./languages.js";
import { settingsFolder } from "./settings-folder.js";
import { Universe, writeAtomic } from "./universe.js";
import { LAYOUT } from "./upgrade.js";

export interface WorldInfo {
  root: string;
  name: string;
  /** When a card or a setting last changed, in milliseconds. */
  lastEdited: number;
}

export interface DeletedWorld {
  /** Where its files are now. */
  folder: string;
  /** Its folder before. */
  from: string;
}

/** Without `maxTokens`, the world follows the limit of the tool. */
export interface Settings { name: string; maxTokens: number | null; genericKeys: string[]; /** Empty: AI follows the language of the card. */ language?: string }

const worldFile = (name: string) => `${stringify({ name }).trimEnd()}
# Words too common in this world to be used as a key or an exclusion
generic_keys: []
`;
const layout = `# How the cards are stored, used by the tool
layout: ${LAYOUT}
`;

function checkFolder(path: unknown): string {
  if (typeof path !== "string" || !isAbsolute(path.trim())) throw new LoreError("Give the full path of a folder.");
  return path.trim();
}

/** Creates a world in `folder`, which must be new or empty, with its settings and its world card. */
export function createWorld(name: string, folder: string): Universe {
  name = String(name ?? "").trim();
  if (!name) throw new LoreError("Give the world a name.");
  const universe = new Universe(checkFolder(folder));
  if (existsSync(universe.root) && (!statSync(universe.root).isDirectory() || readdirSync(universe.root).length)) {
    throw new LoreError(`${universe.root} already exists and is not empty. Choose another name, or add a new folder at the end.`);
  }
  mkdirSync(universe.world, { recursive: true });
  createWorldCard(universe, name);
  writeAtomic(universe.settings, worldFile(name) + layout); // last: the folder is a world once it is complete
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
  writeAtomic(universe.settings, worldFile(newName.trim())); // without a layout: the cards may have the former one
  return { root: universe.root };
}

const DEMO = fileURLToPath(new URL("../../demo", import.meta.url));

/** Copies the demo world into `folder`, so that the original stays intact. A copy made before is kept as it is. Returns its folder. */
export function openDemo(folder = defaultFolder()): string {
  const copy = new Universe(join(folder, "Saltmere demo")), partial = `${copy.root}.partial`;
  if (copy.exists()) return copy.root;
  if (existsSync(copy.root)) throw new LoreError(`${copy.root} already exists and is not a world. Rename or remove it to get the demo.`);
  const original = new Universe(DEMO);
  if (!original.exists()) throw new LoreError("The demo world is missing from this copy of Lore Builder.");
  rmSync(partial, { recursive: true, force: true });
  cpSync(original.world, join(partial, "world"), { recursive: true });
  if (existsSync(original.bots)) cpSync(original.bots, join(partial, "bots"), { recursive: true });
  cpSync(original.settings, join(partial, "world.yaml"));
  renameSync(partial, copy.root); // last: an interrupted copy never looks complete
  return copy.root;
}

/** Changes world.yaml, keeping its comments and any other field. */
export function saveSettings(universe: Universe, { name, maxTokens, genericKeys, language }: Settings) {
  if (typeof name !== "string" || !name.trim()) throw new LoreError("Give the world a name.");
  if (maxTokens !== null && (!Number.isInteger(maxTokens) || maxTokens < 1)) throw new LoreError("The token limit must be a whole number above 0.");
  if (!Array.isArray(genericKeys) || genericKeys.some((k) => typeof k !== "string")) throw new LoreError("Invalid generic keys.");
  if (language && !languageIn(language)) throw new LoreError("Give the language by its name only, such as French.");
  universe.config(); // refuses to touch an unreadable file
  const doc = parseDocument(readFileSync(universe.settings, "utf8"));
  if (!doc.contents) doc.contents = doc.createNode({}) as never;
  doc.set("name", name.trim());
  if (maxTokens === null) doc.delete("max_tokens");
  else doc.set("max_tokens", maxTokens);
  if (language) doc.set("language", languageIn(language));
  else if (language !== undefined) doc.delete("language");
  doc.set("generic_keys", doc.createNode(genericKeys, { flow: true }));
  writeAtomic(universe.settings, doc.toString({ lineWidth: 0 }));
}

export function worldInfo(root: string): WorldInfo {
  const universe = new Universe(root);
  const files = [universe.settings, ...universe.paths().map((p) => universe.file(p)), ...botFiles(universe).map((f) => join(universe.bots, f))];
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

/** The worlds opened lately and the deleted ones, kept in a small file in the user's home folder. */
export class RecentWorlds {
  constructor(private readonly file = join(settingsFolder(), "recent.json")) {}

  private read(): { recent: string[]; deleted: DeletedWorld[] } {
    let data: any;
    try { data = JSON.parse(readFileSync(this.file, "utf8")); }
    catch { /* missing or damaged: start again */ }
    const list = (v: unknown): any[] => (Array.isArray(v) ? v : []);
    return {
      recent: list(data?.recent).filter((p) => typeof p === "string"),
      deleted: list(data?.deleted).filter((d) => typeof d?.folder === "string" && typeof d.from === "string"),
    };
  }

  private write(data: { recent: string[]; deleted: DeletedWorld[] }) {
    writeAtomic(this.file, JSON.stringify(data, null, 2) + "\n");
  }

  addDeleted(world: DeletedWorld) {
    this.write({ recent: this.read().recent, deleted: [world, ...this.deleted()] });
  }

  /** Latest first. Those that were restored or erased are left out. */
  deleted(): DeletedWorld[] {
    return this.read().deleted.filter((d) => new Universe(d.folder).exists());
  }

  add(root: string) {
    const { recent, deleted } = this.read();
    this.write({ recent: [root, ...recent.filter((p) => p !== root)].slice(0, MAX_RECENT), deleted });
  }

  /** Latest first. Worlds that were moved or deleted are left out. */
  list(): WorldInfo[] {
    return this.read().recent.flatMap((p) => {
      try { return new Universe(p).exists() ? [worldInfo(p)] : []; }
      catch { return []; }
    });
  }
}

export const defaultFolder = () => join(homedir(), "world-builder");
