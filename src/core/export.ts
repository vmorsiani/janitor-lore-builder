import { type Card, compare, DEFAULTS, LOGIC, LoreError, type Meta, POIS, tokens } from "./card.js";
import { lint, type Problem } from "./lint.js";
import { idProblems } from "./ids.js";
import { type Universe, writeAtomic } from "./universe.js";

/** Enabled POIs of the district whose _index.md is `index`, in summary order. */
export function poisOf(index: Card, cards: Card[]): Card[] {
  const dir = index.dir ? `${index.dir}/poi` : "poi";
  return cards.filter((c) => c.dir === dir && c.enabled)
    .sort((a, b) => a.rank - b.rank || compare(a.name, b.name));
}

/** The text sent to the model: {{pois}} is replaced with the list of POIs. */
export function render(card: Card, cards: Card[]): string {
  if (!card.body.includes(POIS)) return card.body;
  const lines = poisOf(card, cards).filter((p) => p.summary).map((p) => `- ${p.name}: ${p.summary}`);
  return card.body.replaceAll(POIS, () => lines.join("\n"));
}

/** The lorebook entries, in export order. */
export function ordered(cards: Card[]): Card[] {
  return cards.filter((c) => c.isEntry)
    .sort((a, b) => (a.order === b.order ? 0 : a.order - b.order) || compare(a.rel, b.rel));
}

export function toJson(card: Card, position: number, cards: Card[]): Meta {
  const entry: Meta = {
    ...Object.fromEntries(Object.entries(DEFAULTS).map(([k, v]) => [k, k in card.meta ? card.meta[k] : v])),
    content: render(card, cards), name: card.name, tags: card.tags,
    key: card.keys, keysRaw: card.keys.join(", "),
    keysecondary: card.secondary, keysecondaryRaw: card.secondary.join(", "),
    selectiveLogic: LOGIC.indexOf(card.logic),
    priority: card.meta.priority ?? position,
    insertion_order: card.meta.insertion_order ?? position * 100,
  };
  if (card.id) entry.id = card.id; // otherwise JanitorAI assigns the id on upload
  return Object.fromEntries(Object.entries(entry).sort(([a], [b]) => compare(a, b)));
}

export interface BuildResult {
  /** The exported JSON, missing if the build failed. */
  json?: string;
  count: number;
  tokens: number;
  errors: Problem[];
  /** Changed or missing ids: they block the build unless acceptIds is set. */
  idErrors: Problem[];
  /** Cards still waiting for an id from JanitorAI. */
  withoutId: string[];
}

export function build(universe: Universe, acceptIds = false): BuildResult {
  const cards = universe.loadAll();
  const errors = lint(cards, universe.config()).filter((p) => p.level === "error");
  const { changed, gone } = idProblems(cards, universe.knownIds());
  const idErrors = acceptIds ? [] : [...changed, ...gone];
  const entries = ordered(cards).map((c, i) => toJson(c, i + 1, cards));
  const result: BuildResult = {
    count: entries.length, errors, idErrors,
    tokens: entries.reduce((sum, e) => sum + tokens(e.content as string), 0),
    withoutId: cards.filter((c) => c.isEntry && !c.id).map((c) => c.rel),
  };
  if (errors.length || idErrors.length) return result;
  if (!entries.length) throw new LoreError("No card has a text: nothing to export.");
  result.json = JSON.stringify(entries, null, 2) + "\n";
  writeAtomic(universe.out, result.json);
  universe.saveIds(cards);
  return result;
}
