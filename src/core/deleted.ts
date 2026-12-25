/**
 * Deleting a world, in a way that can be undone. Its files are moved to "Deleted worlds", next to its folder,
 * and never erased. Any other file found in its folder stays there.
 */
import { existsSync, mkdirSync, readdirSync, renameSync, rmdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { stamp } from "./backup.js";
import { LoreError } from "./card.js";
import { Universe } from "./universe.js";
import type { DeletedWorld, RecentWorlds } from "./worlds.js";

const FOLDER = "Deleted worlds";
/** All that this tool writes in the folder of a world. The settings go last: a folder with them is a complete world. */
const PARTS = ["world", "bots", "dist/lorebook.json", "dist/ids.json", "dist/sync.json", "dist/sillytavern", ".trash", ".backup", ".restoring", "world.yaml"];

const partsIn = (root: string) => PARTS.filter((p) => existsSync(join(root, p)));

function removeIfEmpty(folder: string) {
  try { if (!readdirSync(folder).length) rmdirSync(folder); }
  catch { /* missing, or in use: it does no harm */ }
}

/** Moves the files of a world to another folder, all of them or none. */
function moveWorld(from: string, to: string) {
  const moved: string[] = [];
  const move = (part: string, a: string, b: string) => {
    mkdirSync(dirname(join(b, part)), { recursive: true });
    renameSync(join(a, part), join(b, part));
  };
  const tidy = (root: string) => { removeIfEmpty(join(root, "dist")); removeIfEmpty(root); };
  try {
    for (const part of partsIn(from)) { move(part, from, to); moved.push(part); }
  } catch (e) {
    for (const part of moved.reverse()) move(part, to, from);
    tidy(to);
    throw new LoreError(`Nothing was changed: the files in ${from} cannot be moved. Close the programs that use them and try again. (${(e as Error).message})`);
  }
  tidy(from);
}

function freeFolder(path: string, isFree = (p: string) => !existsSync(p)): string {
  let free = path;
  for (let n = 2; !isFree(free); n++) free = `${path} ${n}`;
  return free;
}

const sameName = (a: unknown, b: string) => typeof a === "string" && a.trim().normalize() === b.trim().normalize();

/** Deletes a world, whose name must be given. `leftovers` tells that its folder is still there, with other files. */
export function deleteWorld(universe: Universe, name: unknown, recent: RecentWorlds): { folder: string; leftovers: boolean } {
  if (!sameName(name, universe.name)) throw new LoreError(`Type the name of the world, ${universe.name}, to delete it.`);
  const { root } = universe, above = dirname(root);
  const folder = freeFolder(join(above, FOLDER, `${basename(root) || "world"} ${stamp()}`));
  recent.addDeleted({ folder, from: root }); // first: an entry without its folder is ignored
  try { moveWorld(root, folder); }
  catch (e) { removeIfEmpty(join(above, FOLDER)); throw e; }
  return { folder, leftovers: existsSync(root) };
}

/** Puts a deleted world back in its folder, or in a new one next to it if that one now has another world. Returns its folder. */
export function restoreWorld(folder: unknown, recent: RecentWorlds): string {
  const deleted: DeletedWorld | undefined = recent.deleted().find((d) => d.folder === folder);
  if (!deleted) throw new LoreError("This deleted world is no longer there.");
  const target = freeFolder(deleted.from, (p) => !partsIn(p).length);
  moveWorld(deleted.folder, target);
  removeIfEmpty(dirname(deleted.folder));
  return target;
}
