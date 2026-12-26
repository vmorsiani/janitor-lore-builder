import { existsSync, mkdirSync, readdirSync, renameSync, rmdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { Card, CHILDREN, DEFAULTS, LOGIC, LoreError, type Meta, parseCard, sameValue, slug } from "./card.js";
import { childrenOf, isOn } from "./export.js";
import { addList, CHARACTERS, LIST, listOf, LOCATIONS, mainTag, sectionIn, sectionOf, withMainTag } from "./sections.js";
import { ancestorsOf, DRAFTS, folderOf, INBOX, insideOf, isCardPath, isInside, placeOf, topOf, WORLD_CARD } from "./tree.js";
import { hash, type Universe } from "./universe.js";

/** The card changed on disk since the editor read it. */
export class ConflictError extends LoreError {}

/** Changes to a card. In `fields`, null removes the field. */
export interface Edit { fields: Meta; body?: string }

const isText = (v: unknown) => typeof v === "string";
const isNumber = (v: unknown) => typeof v === "number" && Number.isFinite(v);
const isFlag = (v: unknown) => typeof v === "boolean";
const isTextList = (v: unknown) => Array.isArray(v) && v.every(isText);

/** The fields the editor may change. The id is deliberately not one of them. */
const EDITABLE: Record<string, (v: unknown) => boolean> = {
  name: (v) => isText(v) && (v as string).trim() !== "",
  summary: isText, keys: isTextList, secondary: isTextList, tags: isTextList,
  logic: (v) => LOGIC.includes(v as never),
  order: isNumber, rank: isNumber, probability: isNumber, minMessages: isNumber,
  enabled: isFlag, constant: isFlag, case_sensitive: isFlag, matchWholeWords: isFlag,
};

export function applyEdit(card: Card, { fields, body }: Edit): Card {
  const meta = { ...card.meta };
  for (const [k, v] of Object.entries(fields)) {
    if (!Object.hasOwn(EDITABLE, k)) throw new LoreError(`field "${k}" cannot be edited`);
    if (v === null || (k in DEFAULTS && sameValue(DEFAULTS[k], v))) delete meta[k];
    else if (EDITABLE[k]!(v)) meta[k] = v;
    else throw new LoreError(`invalid value for "${k}"`);
  }
  // The stored text version of the keys is only right for the keys it came with.
  if ("keys" in fields) delete meta.keysRaw;
  if ("secondary" in fields) delete meta.keysecondaryRaw;
  return new Card(card.rel, meta, body ?? card.body);
}

/** The path of a new card: `base`.md, or with a number if it is taken, also by a folder of cards. */
export function freePath(universe: Universe, base: string): string {
  let free = base;
  for (let n = 2; existsSync(universe.file(`${free}.md`)) || existsSync(universe.file(free)); n++) free = `${base}-${n}`;
  return `${free}.md`;
}

/** Refuses any path that would leave world/. */
function checkPath(rel: string) {
  const ok = rel.endsWith(".md") && rel.split("/").every((p) => p && !p.startsWith(".") && !/[\\\0:]/.test(p));
  if (!ok) throw new LoreError(`invalid path: ${rel}`);
}

function readUnchanged(universe: Universe, rel: string, expected: string): string {
  checkPath(rel);
  if (!existsSync(universe.file(rel))) throw new ConflictError(`${rel} no longer exists`);
  const text = universe.read(rel);
  if (hash(text) !== expected) throw new ConflictError(`${rel} changed on disk`);
  return text;
}

/** The new path of each card that moved, by its old one. */
export type Moved = Record<string, string>;
/** Where the card is now. When it moved, what is inside it moved too. */
export interface Placed { path: string; moved: Moved }

/** Saves a card. When its main tag changed, a card directly in a section goes to the section of the new one. */
export function saveCard(universe: Universe, rel: string, expected: string, edit: Edit): Placed {
  const before = parseCard(rel, readUnchanged(universe, rel, expected)), after = applyEdit(before, edit);
  universe.save(after);
  const moved = sameValue(before.tags, after.tags) ? {} : fileByTag(universe, after);
  addMissingLists(universe);
  return { path: moved[rel] ?? rel, moved };
}

/** The section for these tags, or the inbox without a tag. */
export function sectionFor(tags: string[]): string {
  const tag = tags[mainTag(tags)];
  return tag?.trim() ? sectionOf(tag)?.dir ?? slug(tag) : INBOX;
}

/** The tag of a section, spelled as in the cards of this type. */
const tagOf = (dir: string, cards: Card[]) =>
  cards.filter((c) => sectionFor(c.tags) === dir).map((c) => c.tags[mainTag(c.tags)]).find((t) => t !== undefined)
    ?? sectionIn(dir)?.tag ?? dir;

/** The header of a card with these tags in the file `rel`: they are only written when its section does not imply them. */
export function withTags({ tags: _, ...meta }: Meta, tags: string[], rel: string): Meta {
  return sameValue(tags, new Card(rel, {}, "").folderTags) ? meta : { ...meta, tags };
}

/** Renames a file or a folder, and creates the folder it goes to. */
export function moveFile(from: string, to: string) {
  mkdirSync(dirname(to), { recursive: true });
  renameSync(from, to);
}

/** Removes the folder of what was inside a card once it is empty. */
function tidy(universe: Universe, dir: string) {
  while (dir.includes("/") && existsSync(universe.file(dir)) && !readdirSync(universe.file(dir)).length) {
    rmdirSync(universe.file(dir));
    dir = folderOf(dir);
  }
}

/** Moves a card with everything inside it. Tags do not change, `change` can edit the header of the card itself. */
export function moveTree(universe: Universe, rel: string, target: string, change = (meta: Meta, _card: Card): Meta => meta): Moved {
  const moved: Moved = {}, { cards } = universe.load();
  for (const p of universe.paths()) if (p === rel || isInside(p, rel)) moved[p] = p === rel ? target : insideOf(target) + p.slice(insideOf(rel).length);
  moveFile(universe.file(rel), universe.file(target));
  if (existsSync(universe.file(insideOf(rel)))) moveFile(universe.file(insideOf(rel)), universe.file(insideOf(target)));
  for (const c of cards) {
    const to = moved[c.rel];
    if (!to) continue;
    const kept = withTags(c.meta, c.tags, to), meta = c.rel === rel ? change(kept, c) : kept;
    if (!sameValue(meta, c.meta)) universe.save(new Card(to, meta, c.body));
  }
  tidy(universe, folderOf(rel));
  return moved;
}

/** Moves a card that is directly in a section or in the inbox to the section of its main tag. A card inside another one stays there. */
export function fileByTag(universe: Universe, card: Card): Moved {
  const dir = sectionFor(card.tags);
  if (card.isDraft || card.parent || !card.dir || dir === card.dir || !card.tags.length) return {};
  return moveTree(universe, card.rel, freePath(universe, `${dir}/${insideOf(card.file)}`));
}

/**
 * Adds the list of what is inside, at the end or before the headings to fill in, to the cards that have cards inside but no list at all.
 * The rest of the text is not changed. A card without a text is left alone: it is not an entry, only a line in a list.
 */
export function addMissingLists(universe: Universe) {
  const { cards } = universe.load();
  for (const c of cards) {
    if (c.isWorld || !c.isEntry || LIST.test(c.body) || !childrenOf(c, cards).length) continue;
    universe.save(new Card(c.rel, c.meta, addList(c.body, CHILDREN)));
  }
}

/** Whether a folder has no file left. */
const isEmptyFolder = (dir: string) => !readdirSync(dir, { recursive: true, withFileTypes: true }).some((f) => !f.isDirectory());

/** The folder for the cards of a destination: a card, a section, the inbox or the drafts. */
function folderFor(universe: Universe, to: string): string {
  if (!isCardPath(to)) {
    checkPath(`${to}/x.md`);
    if (to.includes("/")) throw new LoreError(`invalid path: ${to}`);
    return to;
  }
  checkPath(to);
  if (to === WORLD_CARD || !existsSync(universe.file(to))) throw new LoreError(`${to} cannot contain cards`);
  return insideOf(to);
}

/**
 * Moves a card, with everything inside it, to a section, the inbox, the drafts or into another card.
 * Only a section changes its main tag. The card is always enabled once it leaves the drafts.
 */
export function moveCard(universe: Universe, rel: string, expected: string, to: string): Placed {
  readUnchanged(universe, rel, expected);
  if (rel === WORLD_CARD) throw new LoreError("the world card cannot be moved");
  if (to === rel || isInside(to, rel)) throw new LoreError("a card cannot go inside itself");
  const dir = folderFor(universe, to);
  if (placeOf(rel) === to) return { path: rel, moved: {} };
  const target = freePath(universe, `${dir}/${insideOf(rel.split("/").at(-1)!)}`), { cards } = universe.load();
  const moved = moveTree(universe, rel, target, (meta, card) => {
    const { enabled: _, ...rest } = meta;
    const kept = card.isDraft !== (topOf(target) === DRAFTS) ? rest : meta;
    return isCardPath(to) || to.startsWith("_") ? kept : withTags(kept, withMainTag(card.tags, tagOf(to, cards)), target);
  });
  addMissingLists(universe);
  return { path: target, moved };
}

export const trashStamp = () => new Date().toISOString().replace(/[:.]/g, "-");

/** What happens to the cards inside a removed one: they go to the trash can too, or to the inbox (for a draft, the drafts). */
export type InsideTo = "trash" | "inbox";

/** Moves a card to .trash/, next to world/, so that it can be recovered. */
export function removeCard(universe: Universe, rel: string, expected: string, insideTo?: InsideTo): { moved: Moved } {
  readUnchanged(universe, rel, expected);
  const inside = universe.paths().filter((p) => isInside(p, rel)), moved: Moved = {}, trash = join(universe.trash, trashStamp());
  if (inside.length && insideTo !== "trash" && insideTo !== "inbox") throw new LoreError("there are cards inside: choose what to do with them");
  const { cards } = universe.load(), card = cards.find((c) => c.rel === rel), wasOff = card !== undefined && !isOn(card, cards);
  if (insideTo === "inbox") {
    const top = topOf(rel) === DRAFTS ? DRAFTS : INBOX;
    for (const p of inside.filter((p) => !ancestorsOf(p).some((a) => inside.includes(a)))) {
      const target = freePath(universe, `${top}/${insideOf(p.split("/").at(-1)!)}`);
      // What was off with the removed card must not come back on by surprise.
      Object.assign(moved, moveTree(universe, p, target, (meta) => (wasOff && top === INBOX ? { ...meta, enabled: false } : meta)));
    }
  }
  moveFile(universe.file(rel), join(trash, rel));
  const folder = insideOf(rel);
  if (existsSync(universe.file(folder))) {
    if (isEmptyFolder(universe.file(folder))) rmSync(universe.file(folder), { recursive: true });
    else moveFile(universe.file(folder), join(trash, folder));
  }
  tidy(universe, folderOf(rel));
  return { moved };
}

export interface NewCard {
  name: string;
  /** A section, the inbox, the drafts, or the card that will contain it. */
  to: string;
  /** The section of its type. Only needed inside another card: a section already gives it. */
  type?: string;
}

function createAt(universe: Universe, rel: string, name: string, body: string, type?: string): string {
  name = name.trim();
  if (!name) throw new LoreError("the name is empty");
  checkPath(rel);
  if (existsSync(universe.file(rel))) throw new LoreError(`${rel} already exists`);
  const meta = { name, keys: [name] };
  universe.save(new Card(rel, type ? withTags(meta, [tagOf(type, universe.load().cards)], rel) : meta, body));
  addMissingLists(universe);
  return rel;
}

/** Creates a card without a text and returns its path. */
export function createCard(universe: Universe, { name, to, type, file }: NewCard & { file?: string }): string {
  const isSection = !isCardPath(to) && !to.startsWith("_");
  return createAt(universe, file ?? `${folderFor(universe, to)}/${slug(name)}.md`, name, "", isSection ? to : type);
}

const worldText = (name: string) => `World: ${name.trim()}\n\nLocations:\n${listOf("location")}`;

/** Creates the card of the world, with the list of its locations. */
export const createWorldCard = (universe: Universe, name: string) => createAt(universe, WORLD_CARD, name, worldText(name));

/** Whether it is still the card that came with a new world: nobody wrote what it says. */
export const isStarter = (card: Card) => card.isWorld && card.body === worldText(card.name)
  && sameValue(card.meta, { name: card.name, keys: [card.name] });

/** Creates the card of a folder of cards that has none. */
export function createMissingCard(universe: Universe, rel: string): string {
  if (!universe.paths().some((p) => isInside(p, rel))) throw new LoreError(`invalid path: ${rel}`);
  return createAt(universe, rel, insideOf(rel).split("/").at(-1)!, "");
}

/** Adds an empty section. */
export function addSection(universe: Universe, dir: string) {
  if (!sectionIn(dir)) throw new LoreError(`unknown section: ${dir}`);
  mkdirSync(universe.file(dir), { recursive: true });
}

/** Removes a section without cards. */
export function removeSection(universe: Universe, dir: string) {
  if (!sections(universe).includes(dir) || dir === CHARACTERS || dir === LOCATIONS) throw new LoreError(`this section cannot be removed: ${dir}`);
  if (!isEmptyFolder(universe.file(dir))) throw new LoreError("this section still has files: move them elsewhere first");
  rmSync(universe.file(dir), { recursive: true });
}

/** The folders of the sections. Characters and locations are always there. */
export function sections(universe: Universe): string[] {
  const found = !existsSync(universe.world) ? [] : readdirSync(universe.world, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !/^[_.]/.test(d.name)).map((d) => d.name);
  return [...new Set([CHARACTERS, LOCATIONS, ...found])].sort();
}

/** The files of the bots about the same character as a card. */
export const botsOf = (meta: Meta): string[] => (Array.isArray(meta.bots) ? meta.bots.map(String) : []);

/** Remembers in a card that a bot is about the same character. */
export function linkToBot(universe: Universe, rel: string, bot: string) {
  const { meta, body } = parseCard(rel, universe.read(rel)), bots = botsOf(meta);
  if (!bots.includes(bot)) universe.save(new Card(rel, { ...meta, bots: [...bots, bot] }, body));
}
