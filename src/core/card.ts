import { Document, isCollection, isMap, isScalar, parseDocument, type Tags, visit } from "yaml";
import { sectionIn, withoutEmptyHeadings } from "./sections.js";
import { DRAFTS, folderOf, parentOf, topOf, WORLD_CARD } from "./tree.js";

export type Meta = Record<string, unknown>;

/** An error to show to the user as is, without a stack trace. */
export class LoreError extends Error {}

/** Placeholder for the list of all the cards inside a card. See LIST in sections.ts for the others. */
export const CHILDREN = "{{children}}";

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
  "priority", "insertion_order", "keysRaw", "keysecondaryRaw", "janitor", "bots"];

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

  get file() { return this.rel.split("/").at(-1)!; }
  /** The card's folder, "" at the root of world/. */
  get dir() { return folderOf(this.rel); }
  /** The path of the card that contains this one, if any. */
  get parent() { return parentOf(this.rel); }

  get id() { return this.meta.id ? String(this.meta.id) : undefined; }
  get name() { return "name" in this.meta ? String(this.meta.name) : this.file.replace(/\.md$/, ""); }
  get keys() { return strings(this.meta.keys); }
  get secondary() { return strings(this.meta.secondary); }
  get logic() { return (this.meta.logic ?? "and_any") as Logic; }
  /** JanitorAI's own text version of the keys, only stored when it is not simply the keys joined with commas. */
  get keysRaw() { return String(this.meta.keysRaw ?? this.keys.join(", ")); }
  get secondaryRaw() { return String(this.meta.keysecondaryRaw ?? this.secondary.join(", ")); }
  /** JanitorAI fields that this tool does not know, exported exactly as they came. */
  get janitor() { return (this.meta.janitor ?? {}) as Meta; }
  /** Whether a script, and not only the keys, decides when the entry triggers. */
  get isScripted() {
    return Boolean(this.meta.activationScript) || (this.meta.activationMode ?? "standard") !== "standard";
  }
  get summary() { return this.meta.summary ? String(this.meta.summary) : ""; }
  get order() { return numberOr(this.meta.order, Infinity); }
  get rank() { return numberOr(this.meta.rank, 9999); }
  /** The card's own switch. The cards that contain it can also turn it off, see isOn in export.ts. */
  get enabled() { return !this.isDraft && Boolean(this.meta.enabled ?? true); }
  get constant() { return Boolean(this.meta.constant); }

  /** The card of the world itself, at the root of world/. */
  get isWorld() { return this.rel === WORLD_CARD; }
  /** In _drafts/: exported as disabled, until it is moved elsewhere. */
  get isDraft() { return topOf(this.rel) === DRAFTS; }
  /** Whether it is exported. Without a text, a card is only a line in a list. */
  /** The text to export: a heading that nobody filled in is left out. */
  get text() { return withoutEmptyHeadings(this.body); }
  get isEntry() { return this.text !== ""; }
  /** Whether it can be in a generated list: the one of its parent, or directly in a section, the one of the world. */
  get isListed() { return this.dir !== "" && !this.dir.startsWith("_") || this.parent !== undefined; }

  /** Tags implied by the section, at any depth. */
  get folderTags(): string[] {
    if (this.isWorld) return ["world"];
    const section = sectionIn(topOf(this.rel));
    return section ? [section.tag] : [];
  }
  get tags() { return "tags" in this.meta ? strings(this.meta.tags) : this.folderTags; }
}

const HEADER = /^---\s*\n([\s\S]*?)\n---[ \t]*(?:\n([\s\S]*))?$/;
// YAML 1.1: a bare yes/no is a boolean, so such words get quoted when written.
// Without its merge keys, so that a field named "<<" is an ordinary field.
const YAML_OPTIONS = {
  version: "1.1",
  customTags: (tags: Tags) => tags.filter((t) => t !== "merge" && !(typeof t === "object" && t.tag === "tag:yaml.org,2002:merge")),
} as const;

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
  if (meta.janitor != null && (typeof meta.janitor !== "object" || Array.isArray(meta.janitor))) {
    throw new LoreError("janitor must be a group of fields");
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
    if (isCollection(node)) {
      node.flow = true;
      // Punctuation and line breaks are only safe between quotes on a single line.
      visit(node, { Scalar(_, item) {
        if (typeof item.value === "string" && !/^[\p{L}\p{N} _.'-]*$/u.test(item.value)) item.type = "QUOTE_DOUBLE";
      } });
    }
    if (isScalar(node) && typeof v === "string" && !v.trim()) node.type = "QUOTE_DOUBLE"; // only spaces or line breaks
    doc.set(k, node);
  }
  const head = doc.toString({ lineWidth: 0, singleQuote: true, flowCollectionPadding: false });
  const text = `---\n${head.trimEnd()}\n---\n${card.body}\n`;
  // Better to refuse than to lose something silently.
  const { meta } = parseCard(card.rel, text);
  const lost = Object.keys(card.meta).find((k) => !sameValue(meta[k], card.meta[k]));
  if (lost) throw new LoreError(`${card.rel}: "${lost}" cannot be saved without changing it`);
  return text;
}

export function slug(s: string): string {
  const ascii = s.normalize("NFKD").replace(/[^\x00-\x7F]/g, "").toLowerCase();
  return ascii.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "entry";
}
