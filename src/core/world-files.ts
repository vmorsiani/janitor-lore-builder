/** The files of a world that can be shared, and nothing else of its folder: no trash can, no backup, no export. */
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DRAFTS } from "./tree.js";
import type { Universe } from "./universe.js";

export const isDraftFile = (path: string) => path.startsWith(`world/${DRAFTS}/`);
export const isBotFile = (path: string) => path.startsWith("bots/");

/** Whether a path, from the folder of the world, is one of its files. Paths that some system cannot write are not. */
export const isWorldFile = (path: string) => /^(world\.yaml|world\/.+\.md|bots\/[^/]+\.(yaml|png))$/.test(path)
  && path.split("/").every((part) => part !== "" && !/^\.|[. ]$|[<>:"\\|?*\x00-\x1f]/.test(part) && !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part));

/** The files of a world on disk, sorted. */
export function worldFiles(universe: Universe): string[] {
  const bots = existsSync(universe.bots) ? readdirSync(universe.bots).map((f) => `bots/${f}`) : [];
  return [...(existsSync(universe.settings) ? ["world.yaml"] : []), ...universe.paths().map((p) => `world/${p}`), ...bots].filter(isWorldFile).sort();
}

export const onDisk = (universe: Universe, path: string) => join(universe.root, ...path.split("/"));
