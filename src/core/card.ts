import { Document, isCollection, isMap, parseDocument } from "yaml";

export type Meta = Record<string, unknown>;

/** An error to show to the user as is, without a stack trace. */
export class LoreError extends Error {}

/** Placeholders for generated lists: the places of an area, the areas of the world. */
export const POIS = "{{pois}}";
export const AREAS = "{{areas}}";

/** JanitorAI defaults: cards only store the values that differ. */
export const DEFAULTS: Meta = {
  activationMode: "standard", activationScript: "", case_sensitive: false,
  category: "other", comment: "", constant: false, enabled: true,
  extensions: {}, groupWeight: 100, inclusionGroupRaw: "",
  keyMatchPriority: false, matchWholeWords: true, minMessages: 0,
  placement: "default", placementPosition: "after",
  prioritizeInclusion: false, probability: 100,
};

/** The index is selectiveLogic, 0 to 3 (SillyTavern convention). */
export const LOGIC = ["and_any", "not_all", "not_any", "and_all"] as const;
export type Logic = (typeof LOGIC)[number];

/** Card fields, on top of those in DEFAULTS. */
export const FRIENDLY = ["name", "id", "order", "rank", "keys", "secondary", "logic", "tags", "summary",
  "priority", "insertion_order"];

export const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
export const sameValue = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
/** Text on a single line, to compare while ignoring whitespace. */
export const flat = (s: string) => s.split(/\s+/).filter(Boolean).join(" ");
/** An estimate for English text. */
export const tokens = (s: string) => Math.round([...s].length / 4);

const strings = (v: unknown) => (Array.isArray(v) ? v.map(String) : []);
const numberOr = (v: unknown, fallback: number) => (typeof v === "number" ? v : fallback);

/** A card: a Markdown file with a YAML header. `rel` is its path inside world/. */
export class Card {
  readonly body: string;

  constructor(readonly rel: string, readonly meta: Meta, body: string) {
    this.body = body.trim();
  }

  private get parts() { return this.rel.split("/"); }
  get file() { return this.parts.at(-1)!; }
  /** The card's folder, "" at the root of world/. */
  get dir() { return this.parts.slice(0, -1).join("/"); }

  get id() { return this.meta.id ? String(this.meta.id) : undefined; }
  get name() { return "name" in this.meta ? String(this.meta.name) : this.file.replace(/\.md$/, ""); }
  get keys() { return strings(this.meta.keys); }
  get secondary() { return strings(this.meta.secondary); }
  get logic() { return (this.meta.logic ?? "and_any") as Logic; }
  get summary() { return this.meta.summary ? String(this.meta.summary) : ""; }
  get order() { return numberOr(this.meta.order, Infinity); }
  get rank() { return numberOr(this.meta.rank, 9999); }
  get enabled() { return Boolean(this.meta.enabled ?? true); }
  get constant() { return Boolean(this.meta.constant); }

  get isIndex() { return this.file === "_index.md"; }
  /** The card of the world itself, at the root of world/. */
  get isWorld() { return this.rel === "_index.md"; }
  /** An area. Its folder is still named districts/, so that older universes keep working. */
  get isArea() { return /^districts\/[^/]+\/_index\.md$/.test(this.rel); }
  get isPoi() { return this.parts.at(-2) === "poi"; }
  /** Without a text, a POI is only a line in its area's list. */
  get isEntry() { return this.body !== ""; }

  /** Tags implied by the folder. */
  get folderTags(): string[] {
    if (this.isWorld) return ["world"];
    return { characters: ["character"], districts: ["location"] }[this.parts[0]!] ?? [];
  }
  get tags() { return "tags" in this.meta ? strings(this.meta.tags) : this.folderTags; }
}

const HEADER = /^---\s*\n([\s\S]*?)\n---[ \t]*(?:\n([\s\S]*))?$/;
// YAML 1.1: a bare yes/no is a boolean, so such words get quoted when written.
const YAML_OPTIONS = { version: "1.1" } as const;

function split(text: string): [head: string, body: string] {
  const m = HEADER.exec(text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n"));
  if (!m) throw new LoreError("missing --- header");
  return [m[1]!, m[2] ?? ""];
}

function parseHead(head: string): Document {
  const doc = parseDocument(head, YAML_OPTIONS);
  if (doc.errors.length) throw new LoreError(`invalid YAML: ${doc.errors[0]!.message}`);
  if (doc.contents !== null && !isMap(doc.contents)) throw new LoreError("invalid header");
  return doc as Document;
}

export function parseCard(rel: string, text: string): Card {
  const [head, body] = split(text);
  const meta = (parseHead(head).toJS() ?? {}) as Meta;
  if (!LOGIC.includes((meta.logic ?? "and_any") as Logic)) {
    throw new LoreError(`logic must be one of ${LOGIC.join(", ")}`);
  }
  for (const f of ["keys", "secondary", "tags"]) {
    if (meta[f] != null && !Array.isArray(meta[f])) throw new LoreError(`${f} must be a list, e.g. [a, b]`);
  }
  for (const f of ["order", "rank"]) {
    if (meta[f] != null && typeof meta[f] !== "number") throw new LoreError(`${f} must be a number`);
  }
  return new Card(rel, meta, body);
}

/** The file's text. With `previous`, field order and YAML comments are kept. */
export function formatCard(card: Card, previous?: string): string {
  const doc = previous === undefined ? new Document({}, YAML_OPTIONS) : parseHead(split(previous)[0]);
  const before = (doc.toJS() ?? {}) as Meta;
  for (const k of Object.keys(before)) if (!(k in card.meta)) doc.delete(k);
  for (const [k, v] of Object.entries(card.meta)) {
    if (k in before && sameValue(before[k], v)) continue;
    const node = doc.createNode(v);
    if (isCollection(node)) node.flow = true;
    doc.set(k, node);
  }
  const head = doc.toString({ lineWidth: 0, singleQuote: true, flowCollectionPadding: false });
  return `---\n${head.trimEnd()}\n---\n${card.body}\n`;
}

export function slug(s: string): string {
  const ascii = s.normalize("NFKD").replace(/[^\x00-\x7F]/g, "").toLowerCase();
  return ascii.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "entry";
}
