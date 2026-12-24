import { type Card, compare, DEFAULTS, LOGIC, LoreError, type Meta, tokens } from "./card.js";
import { lint, type Problem } from "./lint.js";
import { idProblems } from "./ids.js";
import { isOfType, LIST, typeOf } from "./sections.js";
import { recordExport } from "./sync.js";
import { ancestorsOf } from "./tree.js";
import { type Universe, writeAtomic } from "./universe.js";

const byRank = (a: Card, b: Card) => a.rank - b.rank || compare(a.name, b.name);

/** The enabled cards directly inside a card, in list order. For the world, the cards directly in its sections. */
export const childrenOf = (card: Card, cards: Card[]) =>
  cards.filter((c) => c.enabled && (card.isWorld ? c.isListed && !c.parent : c.parent === card.rel)).sort(byRank);

/** The cards that contain this one, the closest first. */
export const parentsOf = (card: Card, cards: Card[]): Card[] =>
  ancestorsOf(card.rel).flatMap((path) => cards.find((c) => c.rel === path) ?? []);

/** Whether the entry can trigger. A card that is off turns off everything inside it, without changing their own switch. */
export const isOn = (card: Card, cards: Card[]) => card.enabled && parentsOf(card, cards).every((c) => c.enabled);

/** Whether part of the text is generated, so that an exported text must not replace it. */
export const isGenerated = (card: Card) => LIST.test(card.body);

/**
 * The list each placeholder of the card stands for: the cards inside it, or only those of one type, under the name
 * of their type. With a single type, a text just above the placeholder is already its heading.
 */
export function listsOf(card: Card, cards: Card[]): Record<string, string> {
  const lists: Record<string, string> = {}, inside = isGenerated(card) ? childrenOf(card, cards) : [];
  for (const m of card.body.matchAll(new RegExp(LIST, "gi"))) {
    const [placeholder, type] = m;
    if (placeholder in lists) continue;
    const groups = new Map<string, { rank: number; lines: string[] }>();
    for (const c of inside) {
      if (type !== undefined && !isOfType(c.tags, type)) continue;
      const { label, rank } = typeOf(c.tags), group = groups.get(label) ?? { rank, lines: [] };
      group.lines.push(c.summary ? `- ${c.name}: ${c.summary}` : `- ${c.name}`);
      groups.set(label, group);
    }
    const above = /([^\n]+)\n?$/.exec(card.body.slice(0, m.index))?.[1]?.trim();
    const hasHeading = groups.size === 1 && above && !above.endsWith("}}");
    lists[placeholder] = [...groups].sort(([a, x], [b, y]) => x.rank - y.rank || compare(a, b))
      .flatMap(([label, { lines }]) => (hasHeading ? lines : [`${label}:`, ...lines])).join("\n");
  }
  return lists;
}

/** The text sent to the model, with {{children}} replaced with its list. */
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
    ...(!isOn(card, cards) && { enabled: false }),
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
  /** How many of the entries are off: drafts, disabled cards and what is inside them. */
  disabled: number;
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
    count: entries.length, disabled: cards.filter((c) => c.isEntry && !isOn(c, cards)).length, errors, idErrors,
    tokens: entries.reduce((sum, e) => sum + tokens(e.content as string), 0),
    withoutId: cards.filter((c) => c.isEntry && !c.id).map((c) => c.rel),
  };
  if (errors.length || idErrors.length) return result;
  if (!entries.length) throw new LoreError("No card has a text: nothing to export.");
  result.json = JSON.stringify(entries, null, 2) + "\n";
  writeAtomic(universe.out, result.json);
  universe.saveIds(cards);
  recordExport(universe, ordered(cards).map((c, i) => (
    { path: c.rel, entry: entries[i]!, ...(isGenerated(c) && { lists: listsOf(c, cards) }) })));
  return result;
}
