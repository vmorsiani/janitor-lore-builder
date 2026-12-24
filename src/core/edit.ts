import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { AREAS, Card, DEFAULTS, LOGIC, LoreError, type Meta, parseCard, POIS, sameValue, slug } from "./card.js";
import { poisOf } from "./export.js";
import { AREAS_DIR, CHARACTERS, mainTag, sameTag, sectionIn, sectionOf } from "./sections.js";
import { hash, type Universe } from "./universe.js";

const POI_LIST = `Points of Interest:\n${POIS}`;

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

/** The path of a new card: `base`.md, or with a number if it is taken. */
export function freePath(universe: Universe, base: string): string {
  let rel = `${base}.md`;
  for (let n = 2; existsSync(universe.file(rel)); n++) rel = `${base}-${n}.md`;
  return rel;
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

/** Saves a card and returns its path: when its main tag changed, it goes to the section of the new one. */
export function saveCard(universe: Universe, rel: string, expected: string, edit: Edit): string {
  const before = parseCard(rel, readUnchanged(universe, rel, expected)), after = applyEdit(before, edit);
  universe.save(after);
  const path = sameValue(before.tags, after.tags) ? rel : fileByTag(universe, after);
  addMissingLists(universe);
  return path;
}

/** The first folder of a path, "" for the card of the world. */
const topOf = (rel: string) => (rel.includes("/") ? rel.split("/")[0]! : "");

/** The tag of a section, spelled as in the cards it already has. */
function tagOf(dir: string, cards: Card[]): string {
  const known = sectionIn(dir)?.tag;
  return cards.filter((c) => topOf(c.rel) === dir).map((c) => c.tags[mainTag(c.tags)])
    .find((t) => t !== undefined && (known ? sameTag(t, known) : slug(t) === dir)) ?? known ?? dir;
}

/** The section for these tags. The inbox without a tag, and for a location, which is either an area or a place. */
export function sectionFor(tags: string[]): string {
  const tag = tags[mainTag(tags)];
  if (!tag?.trim()) return "_inbox";
  const dir = sectionOf(tag)?.dir ?? slug(tag);
  return dir === AREAS_DIR ? "_inbox" : dir;
}

/** The header of a card that goes to `target`: only the tag that sorts it changes. In the inbox and drafts, it keeps them all. */
function retag(card: Card, target: string, cards: Card[]): Meta {
  const from = topOf(card.rel), to = topOf(target);
  if (from === to) return card.meta;
  let tags = card.tags;
  if (!to.startsWith("_")) {
    const tag = tagOf(to, cards), main = mainTag(tags);
    if (main < 0) tags = [tag];
    else if (!sameTag(tags[main]!, tag)) tags = tags.flatMap((t, i) => (i === main ? [tag] : sameTag(t, tag) ? [] : [t]));
  }
  const { tags: _, ...meta } = card.meta;
  return sameValue(tags, new Card(target, {}, "").folderTags) || !tags.length ? meta : { ...meta, tags };
}

/** Moves a card of a section or of the inbox to the section of its main tag. Areas and places stay where they are. */
export function fileByTag(universe: Universe, card: Card): string {
  const dir = sectionFor(card.tags);
  if (card.isDraft || topOf(card.rel) !== card.dir || !card.dir || dir === card.dir || !card.tags.length) return card.rel;
  const target = freePath(universe, `${dir}/${card.file.replace(/\.md$/, "")}`);
  mkdirSync(dirname(universe.file(target)), { recursive: true });
  renameSync(universe.file(card.rel), universe.file(target));
  universe.save(new Card(target, retag(card, target, universe.load().cards), card.body));
  return target;
}

/**
 * Adds the list of places at the end of the areas that have places but no {{pois}}. The rest of the text is not changed.
 * An area without a text is left alone: it is not an entry, only a line in the world's list.
 */
export function addMissingLists(universe: Universe) {
  const { cards } = universe.load();
  for (const c of cards) {
    if (!c.isArea || !c.isEntry || c.body.includes(POIS) || !poisOf(c, cards).length) continue;
    universe.save(new Card(c.rel, c.meta, `${c.body}\n\n${POI_LIST}`));
  }
}

export const AREA_CARD = /^areas\/([^/]+)\/_index\.md$/;

/** Whether a folder has no file left, apart from `except`. */
const isEmptyFolder = (dir: string, except?: string) => !readdirSync(dir, { recursive: true, withFileTypes: true })
  .some((f) => !f.isDirectory() && join(f.parentPath, f.name) !== except);

/**
 * Moves a card to another folder of world/ and returns its new path.
 * The tag that sorts it follows, and it is always enabled once it leaves the drafts.
 * In "areas", it becomes an area with its own folder. An area without places can become an ordinary card again.
 */
export function moveCard(universe: Universe, rel: string, expected: string, dir: string): string {
  readUnchanged(universe, rel, expected);
  const area = AREA_CARD.exec(rel)?.[1], file = rel.split("/").at(-1)!;
  if (!area && file === "_index.md") throw new LoreError("the world card cannot be moved");
  const target = dir !== "areas" ? `${dir}/${area ? `${area}.md` : file}`
    : area ? rel : `areas/${file.replace(/\.md$/, "")}/_index.md`;
  checkPath(target);
  if (target === rel) return rel;
  const from = universe.file(rel), to = universe.file(target), { cards } = universe.load(), card = parseCard(rel, universe.read(rel));
  if (area && (dir.startsWith(`areas/${area}/`) || !isEmptyFolder(dirname(from), from))) {
    throw new LoreError("this area has places: move them elsewhere first");
  }
  if (existsSync(to)) throw new LoreError(`${target} already exists`);
  mkdirSync(dirname(to), { recursive: true });
  renameSync(from, to);
  if (area) rmSync(dirname(from), { recursive: true });
  const meta = { ...retag(card, target, cards) };
  if (card.isDraft !== new Card(target, meta, "").isDraft) delete meta.enabled;
  if (!sameValue(meta, card.meta)) universe.save(new Card(target, meta, card.body));
  addMissingLists(universe);
  return target;
}

const trashStamp = () => new Date().toISOString().replace(/[:.]/g, "-");

/** Moves a card to .trash/, next to world/, so that it can be recovered. */
export function trashCard(universe: Universe, rel: string, expected: string, stamp = trashStamp()): string {
  readUnchanged(universe, rel, expected);
  const target = join(universe.trash, stamp, rel);
  mkdirSync(dirname(target), { recursive: true });
  renameSync(universe.file(rel), target);
  // Without this, a deleted area would come back as an empty one.
  const dir = dirname(universe.file(rel));
  if (AREA_CARD.test(rel) && isEmptyFolder(dir)) rmSync(dir, { recursive: true });
  return target;
}

/** What happens to the places of a removed area. */
export type PlacesTo = "trash" | "inbox";

/** Moves a card to .trash/. For an area, its places go with it or to the inbox. Returns the new path of the moved ones. */
export function removeCard(universe: Universe, rel: string, expected: string, placesTo?: PlacesTo): { moved: Record<string, string> } {
  readUnchanged(universe, rel, expected);
  const area = AREA_CARD.exec(rel)?.[1], moved: Record<string, string> = {}, stamp = trashStamp();
  const places = area ? universe.paths().filter((p) => p !== rel && p.startsWith(`areas/${area}/`)) : [];
  if (places.length && placesTo !== "trash" && placesTo !== "inbox") {
    throw new LoreError("this area has places: choose what to do with them");
  }
  const { cards } = universe.load(), areaIsOff = cards.find((c) => c.rel === rel)?.enabled === false;
  for (const p of places) {
    if (placesTo === "trash") { trashCard(universe, p, hash(universe.read(p)), stamp); continue; }
    const target = freePath(universe, `_inbox/${p.split("/").at(-1)!.replace(/\.md$/, "")}`);
    mkdirSync(dirname(universe.file(target)), { recursive: true });
    renameSync(universe.file(p), universe.file(target));
    moved[p] = target;
    const place = cards.find((c) => c.rel === p);
    if (!place) continue;
    // A place that was off with its area must not come back on by surprise.
    universe.save(new Card(target, { ...retag(place, target, cards), ...(areaIsOff && { enabled: false }) }, place.body));
  }
  trashCard(universe, rel, expected, stamp); // last: its folder goes away once it is empty
  return { moved };
}

export interface NewCard {
  name: string;
  kind: "world" | "area" | "card";
  /** The folder of a card. For an area, only when its folder exists without an _index.md. */
  dir?: string;
}

/** Creates a card and returns its path. */
export function createCard(universe: Universe, { name, kind, dir }: NewCard): string {
  name = name.trim();
  if (!name) throw new LoreError("the name is empty");
  const rel = kind === "world" ? "_index.md"
    : kind === "area" ? `${dir ?? `areas/${slug(name)}`}/_index.md`
    : `${dir}/${slug(name)}.md`;
  checkPath(rel);
  if (existsSync(universe.file(rel))) throw new LoreError(`${rel} already exists`);
  const body = { world: `World: ${name}\n\nAreas:\n${AREAS}`, area: `Area: ${name}\n\n${POI_LIST}`, card: "" }[kind];
  const isPoi = rel.split("/").at(-2) === "poi";
  const meta: Meta = isPoi ? { name } : { name, keys: [name] }, top = topOf(rel);
  const tags = top && !top.startsWith("_") ? [tagOf(top, universe.load().cards)] : [];
  if (tags.length && !sameValue(tags, new Card(rel, meta, body).folderTags)) meta.tags = tags;
  universe.save(new Card(rel, meta, body));
  addMissingLists(universe);
  return rel;
}

/** Adds an empty section. */
export function addSection(universe: Universe, dir: string) {
  if (!sectionIn(dir)) throw new LoreError(`unknown section: ${dir}`);
  mkdirSync(universe.file(dir), { recursive: true });
}

/** Removes a section without cards. */
export function removeSection(universe: Universe, dir: string) {
  if (!sections(universe).includes(dir) || dir === CHARACTERS) throw new LoreError(`this section cannot be removed: ${dir}`);
  if (!isEmptyFolder(universe.file(dir))) throw new LoreError("this section still has files: move them elsewhere first");
  rmSync(universe.file(dir), { recursive: true });
}

/** The folders of the sections on disk, apart from areas. */
const sections = (universe: Universe) => !existsSync(universe.world) ? [] : readdirSync(universe.world, { withFileTypes: true })
  .filter((d) => d.isDirectory() && !/^[_.]/.test(d.name) && d.name !== AREAS_DIR).map((d) => d.name);

/** The folders a card can be moved to. */
export function folders(universe: Universe): string[] {
  const areas = join(universe.world, "areas");
  const found = new Set([CHARACTERS, "_drafts", ...sections(universe)]);
  if (existsSync(areas)) {
    for (const d of readdirSync(areas, { withFileTypes: true })) {
      if (d.isDirectory()) found.add(`areas/${d.name}/poi`);
    }
  }
  for (const p of universe.paths()) {
    const dir = p.split("/").slice(0, -1).join("/");
    if (dir && !/^areas\/[^/]+$/.test(dir)) found.add(dir);
  }
  return [...found].sort();
}
