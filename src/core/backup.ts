/** Copies of a whole world, in .backup/<date and time>/. Next to world/, so they are never exported nor copied again. */
import { cpSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { LoreError } from "./card.js";
import { Universe } from "./universe.js";

const folderOf = (universe: Universe) => join(universe.root, ".backup");
/** What a copy contains. */
const partsOf = (universe: Universe) => [universe.settings, universe.world, universe.bots, dirname(universe.out), universe.trash];

/** The local date and time, as a folder name that sorts well: 2026-01-31_18-05-09. */
export function stamp(now = new Date()): string {
  const two = (n: number) => String(n).padStart(2, "0");
  return `${[now.getFullYear(), two(now.getMonth() + 1), two(now.getDate())].join("-")}_${[now.getHours(), now.getMinutes(), now.getSeconds()].map(two).join("-")}`;
}

/** Copies the settings, the cards, the bots, what was exchanged with JanitorAI and the trash can. The copy is itself a world. Returns its folder. */
export function backUp(universe: Universe): string {
  const base = join(folderOf(universe), stamp());
  let target = base;
  for (let n = 2; existsSync(target); n++) target = `${base}-${n}`;
  const partial = `${target}.partial`; // renamed at the end, so that an interrupted copy never looks complete
  mkdirSync(partial, { recursive: true });
  for (const from of partsOf(universe)) {
    if (existsSync(from)) cpSync(from, join(partial, basename(from)), { recursive: true });
  }
  renameSync(partial, target);
  return target;
}

export interface Backup {
  /** Its folder in .backup/, which identifies it. */
  name: string;
  /** In milliseconds. */
  madeAt: number;
  cards: number;
}

/** Copies made by an earlier version are named after the UTC time, the others after the local one. */
function dateOf(name: string): number | undefined {
  const m = /^(\d{4}-\d\d-\d\d)[T_](\d\d)-(\d\d)-(\d\d)(-\d{3}Z)?/.exec(name);
  const time = m ? Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4]}${m[5] ? m[5].replace("-", ".") : ""}`) : NaN;
  return Number.isNaN(time) ? undefined : time;
}

/** The copies that can be restored, latest first. */
export function listBackups(universe: Universe): Backup[] {
  const folder = folderOf(universe);
  if (!existsSync(folder)) return [];
  return readdirSync(folder, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.endsWith(".partial")).flatMap(({ name }) => {
    const copy = new Universe(join(folder, name));
    if (!copy.exists() || !existsSync(copy.world)) return [];
    return [{ name, madeAt: dateOf(name) ?? statSync(copy.root).mtimeMs, cards: copy.paths().length }];
  }).sort((a, b) => b.madeAt - a.madeAt || b.name.localeCompare(a.name, undefined, { numeric: true }));
}

/** Puts the world back as it was in a copy, which is kept. Returns the folder of the copy of the current world made before. */
export function restoreBackup(universe: Universe, name: string): string {
  if (!listBackups(universe).some((b) => b.name === name)) throw new LoreError("This backup is no longer there, or is not complete.");
  const copy = new Universe(join(folderOf(universe), name));
  copy.config(); // refuses settings that cannot be read
  const before = backUp(universe), work = join(universe.root, ".restoring");
  rmSync(work, { recursive: true, force: true });
  // Copied entirely first: the current files are only replaced by a complete copy.
  const parts = partsOf(universe), from = partsOf(copy), ready = (path: string) => join(work, "new", basename(path));
  for (const dir of ["new", "old"]) mkdirSync(join(work, dir), { recursive: true });
  for (const path of from) if (existsSync(path)) cpSync(path, ready(path), { recursive: true });
  for (const path of parts) {
    if (existsSync(path)) renameSync(path, join(work, "old", basename(path)));
    if (existsSync(ready(path))) renameSync(ready(path), path);
  }
  rmSync(work, { recursive: true });
  return before;
}
