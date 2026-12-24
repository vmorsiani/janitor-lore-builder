/**
 * Converts the worlds made before any card could contain others. They had areas/<area>/_index.md for an area and
 * areas/<area>/poi/*.md for its places, with their own placeholders. Both are now ordinary cards of locations/.
 */
import { cpSync, existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { parseDocument } from "yaml";
import { CHILDREN } from "./card.js";
import { freePath, moveFile } from "./edit.js";
import { LOCATIONS } from "./sections.js";
import { insideOf } from "./tree.js";
import { type KnownIds, type Universe, writeAtomic } from "./universe.js";

/** Kept in world.yaml. Without it, a world may have the former layout. */
export const LAYOUT = 2;
const OLD_LISTS = /\{\{(?:pois|areas)\}\}/g;

/** The path of a card since then. Also for the versions of texts in the trash can, in .txt. */
export const newPath = (old: string) => old
  .replace(/^areas\/([^/]+)\/poi\//, "areas/$1/").replace(/^areas\//, `${LOCATIONS}/`)
  .replace(/^([^/]+\/.+)\/_index\.(md|txt)$/, "$1.$2");

const filesIn = (dir: string) => !existsSync(dir) ? [] : readdirSync(dir, { recursive: true, withFileTypes: true })
  .filter((f) => !f.isDirectory()).map((f) => join(f.parentPath, f.name).slice(dir.length + 1).replaceAll("\\", "/")).sort();

/** The text of a card with the current placeholder. The header is not touched. */
function convertText(file: string) {
  const text = readFileSync(file, "utf8"), [, head = "", body = text] = /^(﻿?---[\s\S]*?\n---[ \t]*\r?\n)([\s\S]*)$/.exec(text) ?? [];
  const next = head + body.replace(OLD_LISTS, CHILDREN);
  if (next !== text) writeAtomic(file, next);
}

/** Converts the world if needed. Returns the folder of the copy made before, or undefined if there was nothing to convert. */
export function upgrade(universe: Universe): string | undefined {
  universe.config(); // refuses to touch a world whose settings cannot be read
  const settings = parseDocument(readFileSync(universe.settings, "utf8"));
  if (settings.get("layout") === LAYOUT) return;
  const cards = universe.paths();
  const isOld = cards.some((p) => newPath(p) !== p || (OLD_LISTS.lastIndex = 0, OLD_LISTS.test(universe.read(p))));
  let backup: string | undefined;
  if (isOld) {
    backup = join(universe.root, ".backup", new Date().toISOString().replace(/[:.]/g, "-"));
    for (const from of [universe.settings, universe.world, dirname(universe.out), universe.trash]) {
      if (existsSync(from)) cpSync(from, join(backup, basename(from)), { recursive: true });
    }
    convert(universe);
  }
  if (!settings.contents) settings.contents = settings.createNode({}) as never;
  settings.set("layout", LAYOUT);
  writeAtomic(universe.settings, settings.toString({ lineWidth: 0, flowCollectionPadding: false }));
  return backup;
}

function convert(universe: Universe) {
  const renamed = new Map<string, string>();
  for (const old of filesIn(universe.world)) {
    const wanted = newPath(old);
    if (wanted === old) continue;
    const to = !existsSync(universe.file(wanted)) ? wanted : wanted.endsWith(".md") ? freePath(universe, insideOf(wanted)) : old;
    if (to === old) continue;
    moveFile(universe.file(old), universe.file(to));
    renamed.set(old, to);
  }
  const areas = universe.file("areas");
  if (existsSync(areas) && !filesIn(areas).length) rmSync(areas, { recursive: true });
  for (const p of universe.paths()) convertText(universe.file(p));

  for (const file of filesIn(universe.trash)) {
    const [removal, ...rest] = file.split("/"), old = rest.join("/");
    let to = join(universe.trash, removal!, newPath(old));
    if (newPath(old) !== old && !existsSync(to)) moveFile(join(universe.trash, file), to);
    else to = join(universe.trash, file);
    if (to.endsWith(".md")) convertText(to);
  }

  const pathNow = (old: string) => renamed.get(old) ?? newPath(old);
  if (existsSync(universe.ids)) {
    const ids = JSON.parse(readFileSync(universe.ids, "utf8")) as KnownIds;
    for (const known of Object.values(ids)) if (known.path) known.path = pathNow(known.path);
    writeAtomic(universe.ids, JSON.stringify(ids, null, 2) + "\n");
  }
  if (existsSync(universe.sync)) {
    const stored = JSON.parse(readFileSync(universe.sync, "utf8")) as { entries: Record<string, { path?: string; lists?: Record<string, string> }> };
    for (const known of Object.values(stored.entries)) {
      if (known.path) known.path = pathNow(known.path);
      if (known.lists) known.lists = Object.fromEntries(Object.entries(known.lists).map(([k, list]) => [k.replace(OLD_LISTS, CHILDREN), list]));
    }
    writeAtomic(universe.sync, JSON.stringify(stored) + "\n");
  }
}
