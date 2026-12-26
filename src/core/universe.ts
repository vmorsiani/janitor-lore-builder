import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { parse } from "yaml";
import { languageIn } from "./languages.js";
import { Card, compare, formatCard, LoreError, parseCard } from "./card.js";

/** `maxTokens` is the limit of the world or, without one, the one of the tool. `ownMaxTokens` is only the one of the world. */
export interface Config { name: string; genericKeys: Set<string>; maxTokens: number; ownMaxTokens?: number; /** The one AI writes in. Without it, AI follows the card. */ language?: string }
export interface Loaded { cards: Card[]; invalid: { path: string; message: string }[] }
/** Ids known at the last import or build. `path` is missing when they come from lorebook.json. */
export type KnownIds = Record<string, { name: string; path?: string }>;

export const hash = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 16);

/** Writes then renames, so a reader never sees a half-written file. */
export function writeAtomic(path: string, text: string | Uint8Array) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, path);
}

/** A universe folder: world.yaml (name and settings), world/ (the cards), bots/ and dist/ (the export). */
export class Universe {
  /** The limit for a card, in the worlds that do not have their own: max_tokens in config.yaml. */
  static defaultMaxTokens = 400;
  readonly root: string;
  readonly settings: string;
  readonly world: string;
  /** The bots, see bots.ts. */
  readonly bots: string;
  readonly out: string;
  readonly ids: string;
  /** What was last exchanged with JanitorAI, see sync.ts. */
  readonly sync: string;
  readonly trash: string;

  constructor(root: string) {
    this.root = resolve(root);
    this.settings = join(this.root, "world.yaml");
    this.world = join(this.root, "world");
    this.bots = join(this.root, "bots");
    this.out = join(this.root, "dist", "lorebook.json");
    this.ids = join(this.root, "dist", "ids.json");
    this.sync = join(this.root, "dist", "sync.json");
    this.trash = join(this.root, ".trash");
  }

  /** Whether the folder really is a universe. */
  exists() { return existsSync(this.settings); }

  /** The name in world.yaml, or else the folder's. */
  get name() {
    try { return this.config().name; } catch { return basename(this.root); }
  }

  file(rel: string) { return join(this.world, rel); }

  /** Sorted card paths inside world/. */
  paths(): string[] {
    if (!existsSync(this.world)) return [];
    return readdirSync(this.world, { recursive: true, encoding: "utf8" })
      .map((p) => p.replaceAll("\\", "/"))
      .filter((p) => p.endsWith(".md") && statSync(this.file(p)).isFile())
      .sort(compare);
  }

  read(rel: string) { return readFileSync(this.file(rel), "utf8"); }

  /** Loads every card; an unreadable one does not prevent reading the others. */
  load(): Loaded {
    const cards: Card[] = [], invalid: Loaded["invalid"] = [];
    for (const path of this.paths()) {
      try { cards.push(parseCard(path, this.read(path))); }
      catch (e) {
        if (!(e instanceof LoreError)) throw e;
        invalid.push({ path, message: e.message });
      }
    }
    return { cards, invalid };
  }

  /** Like load(), but refuses to go on if a card is unreadable. */
  loadAll(): Card[] {
    const { cards, invalid } = this.load();
    if (invalid.length) throw new LoreError(invalid.map((i) => `${i.path}: ${i.message}`).join("\n"));
    return cards;
  }

  save(card: Card) {
    const path = this.file(card.rel);
    writeAtomic(path, formatCard(card, existsSync(path) ? readFileSync(path, "utf8") : undefined));
  }

  config(): Config {
    const path = this.settings;
    let raw: Record<string, unknown> = {};
    if (existsSync(path)) {
      try { raw = parse(readFileSync(path, "utf8")) ?? {}; }
      catch (e) { throw new LoreError(`world.yaml: invalid YAML: ${(e as Error).message}`); }
    }
    const own = typeof raw.max_tokens === "number" && raw.max_tokens > 0 ? raw.max_tokens : undefined;
    const language = languageIn(raw.language);
    const generic = Array.isArray(raw.generic_keys) ? raw.generic_keys : [];
    return {
      name: raw.name ? String(raw.name) : basename(this.root),
      genericKeys: new Set(generic.map((k) => String(k).toLowerCase())),
      maxTokens: own ?? Universe.defaultMaxTokens,
      ...(own !== undefined && { ownMaxTokens: own }),
      ...(language && { language }),
    };
  }

  /** The reference ids: dist/ids.json, or else the last generated export. */
  knownIds(): KnownIds {
    if (existsSync(this.ids)) return JSON.parse(readFileSync(this.ids, "utf8"));
    if (!existsSync(this.out)) return {};
    const entries = JSON.parse(readFileSync(this.out, "utf8")) as { id?: string; name: string }[];
    return Object.fromEntries(entries.filter((e) => e.id).map((e) => [e.id, { name: e.name }]));
  }

  saveIds(cards: Card[]) {
    const ids: KnownIds = {};
    for (const c of cards) if (c.id) ids[c.id] = { name: c.name, path: c.rel };
    this.writeIds(ids);
  }
  writeIds(ids: KnownIds) {
    writeAtomic(this.ids, JSON.stringify(ids, null, 2) + "\n");
  }
}
