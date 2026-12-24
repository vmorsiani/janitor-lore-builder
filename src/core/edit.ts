import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { AREAS, Card, DEFAULTS, LOGIC, LoreError, type Meta, parseCard, POIS, sameValue, slug } from "./card.js";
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

export function saveCard(universe: Universe, rel: string, expected: string, edit: Edit) {
  universe.save(applyEdit(parseCard(rel, readUnchanged(universe, rel, expected)), edit));
}

const AREA_CARD = /^areas\/([^/]+)\/_index\.md$/;

/** Whether a folder has no file left, apart from `except`. */
const isEmptyFolder = (dir: string, except?: string) => !readdirSync(dir, { recursive: true, withFileTypes: true })
  .some((f) => !f.isDirectory() && join(f.parentPath, f.name) !== except);

/**
 * Moves a card to another folder of world/ and returns its new path.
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
  const from = universe.file(rel), to = universe.file(target);
  if (area && (dir.startsWith(`areas/${area}/`) || !isEmptyFolder(dirname(from), from))) {
    throw new LoreError("this area has places: move them elsewhere first");
  }
  if (existsSync(to)) throw new LoreError(`${target} already exists`);
  mkdirSync(dirname(to), { recursive: true });
  renameSync(from, to);
  if (area) rmSync(dirname(from), { recursive: true });
  return target;
}

/** Moves a card to .trash/, next to world/, so that it can be recovered. */
export function trashCard(universe: Universe, rel: string, expected: string): string {
  readUnchanged(universe, rel, expected);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const target = join(universe.root, ".trash", stamp, rel);
  mkdirSync(dirname(target), { recursive: true });
  renameSync(universe.file(rel), target);
  // Without this, a deleted area would come back as an empty one.
  const dir = dirname(universe.file(rel));
  if (AREA_CARD.test(rel) && isEmptyFolder(dir)) rmSync(dir, { recursive: true });
  return target;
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
  const body = { world: `World: ${name}\n\nAreas:\n${AREAS}`, area: `Area: ${name}\n\nPoints of Interest:\n${POIS}`, card: "" }[kind];
  const isPoi = rel.split("/").at(-2) === "poi";
  universe.save(new Card(rel, isPoi ? { name } : { name, keys: [name] }, body));
  return rel;
}

/** The folders a card can be moved to. */
export function folders(universe: Universe): string[] {
  const areas = join(universe.world, "areas");
  const found = new Set(["characters"]);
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
