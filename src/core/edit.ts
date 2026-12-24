import { existsSync, mkdirSync, readdirSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";
import { Card, DEFAULTS, LOGIC, LoreError, type Meta, parseCard, sameValue, slug } from "./card.js";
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

/** Moves a card to another folder of world/ and returns its new path. */
export function moveCard(universe: Universe, rel: string, expected: string, dir: string): string {
  readUnchanged(universe, rel, expected);
  const target = `${dir}/${rel.split("/").at(-1)}`;
  checkPath(target);
  if (target === rel) return rel;
  if (rel.endsWith("_index.md")) throw new LoreError("a district's _index.md cannot be moved");
  if (existsSync(universe.file(target))) throw new LoreError(`${target} already exists`);
  mkdirSync(dirname(universe.file(target)), { recursive: true });
  renameSync(universe.file(rel), universe.file(target));
  return target;
}

/** Moves a card to .trash/, next to world/, so that it can be recovered. */
export function trashCard(universe: Universe, rel: string, expected: string): string {
  readUnchanged(universe, rel, expected);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const target = join(universe.root, ".trash", stamp, rel);
  mkdirSync(dirname(target), { recursive: true });
  renameSync(universe.file(rel), target);
  return target;
}

/** Creates a card in `dir`, or a new district when `dir` is null. Returns its path. */
export function createCard(universe: Universe, name: string, dir: string | null): string {
  name = name.trim();
  if (!name) throw new LoreError("the name is empty");
  const rel = dir === null ? `districts/${slug(name)}/_index.md` : `${dir}/${slug(name)}.md`;
  checkPath(rel);
  if (existsSync(universe.file(rel))) throw new LoreError(`${rel} already exists`);
  const isPoi = rel.split("/").at(-2) === "poi";
  universe.save(new Card(rel, isPoi ? { name } : { name, keys: [name] }, dir === null ? `Location: ${name}\n\n{{pois}}` : ""));
  return rel;
}

/** The folders a card can be moved to. */
export function folders(universe: Universe): string[] {
  const districts = join(universe.world, "districts");
  const found = new Set(["characters"]);
  if (existsSync(districts)) {
    for (const d of readdirSync(districts, { withFileTypes: true })) {
      if (d.isDirectory()) found.add(`districts/${d.name}/poi`);
    }
  }
  for (const p of universe.paths()) {
    const dir = p.split("/").slice(0, -1).join("/");
    if (dir && !/^districts\/[^/]+$/.test(dir)) found.add(dir);
  }
  return [...found].sort();
}
