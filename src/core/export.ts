import { AREAS, type Card, compare, DEFAULTS, LOGIC, LoreError, type Meta, POIS, tokens } from "./card.js";
import { lint, type Problem } from "./lint.js";
import { idProblems } from "./ids.js";
import { knownAs, recordExport, snapshots } from "./sync.js";
import { type Universe, writeAtomic } from "./universe.js";

const byRank = (a: Card, b: Card) => a.rank - b.rank || compare(a.name, b.name);

/** Enabled POIs of the area whose _index.md is `index`, in list order. */
export function poisOf(index: Card, cards: Card[]): Card[] {
  const dir = index.dir ? `${index.dir}/poi` : "poi";
  return cards.filter((c) => c.dir === dir && c.enabled).sort(byRank);
}

/** Enabled areas, in list order. */
export const areasOf = (cards: Card[]) => cards.filter((c) => c.isArea && c.enabled).sort(byRank);

/** Whether part of the text is generated, so that an exported text must not replace it. */
export const isGenerated = (card: Card) => card.body.includes(POIS) || (card.isWorld && card.body.includes(AREAS));

/** The list each placeholder of the card stands for. */
export function listsOf(card: Card, cards: Card[]): Record<string, string> {
  const lists: Record<string, string> = {};
  const lines = (listed: Card[]) => listed.map((c) => (c.summary ? `- ${c.name}: ${c.summary}` : `- ${c.name}`)).join("\n");
  if (card.body.includes(POIS)) lists[POIS] = lines(poisOf(card, cards));
  if (card.isWorld && card.body.includes(AREAS)) lists[AREAS] = lines(areasOf(cards));
  return lists;
}

/** The text sent to the model, with {{pois}} and, in the world card, {{areas}} replaced with their list. */
export function render(card: Card, cards: Card[]): string {
  let text = card.body;
  for (const [placeholder, list] of Object.entries(listsOf(card, cards))) text = text.replaceAll(placeholder, () => list);
  return text;
}

/** The lorebook entries, in export order. */
export function ordered(cards: Card[]): Card[] {
  return cards.filter((c) => c.isEntry)
    .sort((a, b) => (a.order === b.order ? 0 : a.order - b.order) || compare(a.rel, b.rel));
}

export function toJson(card: Card, position: number, cards: Card[]): Meta {
  const entry: Meta = {
    ...card.janitor,
    ...Object.fromEntries(Object.entries(DEFAULTS).map(([k, v]) => [k, k in card.meta ? card.meta[k] : v])),
    content: render(card, cards), name: card.name, tags: card.tags,
    key: card.keys, keysRaw: card.keysRaw,
    keysecondary: card.secondary, keysecondaryRaw: card.secondaryRaw,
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
  /** Changed or missing ids, and entries that became drafts: they block the build unless acceptIds is set. */
  idErrors: Problem[];
  /** Cards still waiting for an id from JanitorAI. */
  withoutId: string[];
}

/** Drafts that were in the last export or import: without them, the new export removes them from JanitorAI. */
function newDrafts(universe: Universe, cards: Card[]): Problem[] {
  const last = snapshots(universe).at(-1) ?? [], published = new Set(cards.filter((c) => c.isEntry).map((c) => c.name));
  return cards.filter((c) => c.isDraft && knownAs(last, c) && (c.id || !published.has(c.name))).map((c) => (
    { level: "error", message: `"${c.name}" is now a draft: it will be gone from JanitorAI once you paste this export there` }));
}

export function build(universe: Universe, acceptIds = false): BuildResult {
  const cards = universe.loadAll();
  const errors = lint(cards, universe.config()).filter((p) => p.level === "error");
  const { changed, gone } = idProblems(cards, universe.knownIds());
  const idErrors = acceptIds ? [] : [...changed, ...gone, ...newDrafts(universe, cards)];
  const entries = ordered(cards).map((c, i) => toJson(c, i + 1, cards));
  const result: BuildResult = {
    count: entries.length, errors, idErrors,
    tokens: entries.reduce((sum, e) => sum + tokens(e.content as string), 0),
    withoutId: cards.filter((c) => c.isEntry && !c.id).map((c) => c.rel),
  };
  if (errors.length || idErrors.length) return result;
  if (!entries.length) throw new LoreError(cards.some((c) => c.isDraft) ? "Nothing to export: drafts are left out, and no other card has a text." : "No card has a text: nothing to export.");
  result.json = JSON.stringify(entries, null, 2) + "\n";
  writeAtomic(universe.out, result.json);
  universe.saveIds(cards);
  recordExport(universe, ordered(cards).map((c, i) => (
    { path: c.rel, entry: entries[i]!, ...(isGenerated(c) && { lists: listsOf(c, cards) }) })));
  return result;
}
