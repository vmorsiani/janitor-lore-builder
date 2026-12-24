/** The trash can: .trash/, next to world/ and thus never exported. Files are in <time of removal>/<path in world/>. */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { LoreError, parseCard } from "./card.js";
import { addMissingLists, AREA_CARD, freePath } from "./edit.js";
import type { Universe } from "./universe.js";

export interface Trashed {
  /** Path inside .trash/, which identifies the item. */
  file: string;
  /** Where the card was in world/. */
  path: string;
  name: string;
  id?: string;
  /** In milliseconds. */
  removedAt: number;
  /** "text": a version of a text that was not kept during an import. It cannot be restored as a card. */
  kind: "card" | "text";
}

/** What is in the trash can, latest first. */
export function listTrash(universe: Universe): Trashed[] {
  if (!existsSync(universe.trash)) return [];
  return readdirSync(universe.trash, { recursive: true, withFileTypes: true }).filter((f) => f.isFile())
    .map((f) => join(f.parentPath, f.name).slice(universe.trash.length + 1).replaceAll("\\", "/"))
    .flatMap((file): Trashed[] => {
      const m = /^(\d{4}-\d\d-\d\dT\d\d)-(\d\d)-(\d\d)-(\d{3}Z)\/(.+\.(md|txt))$/.exec(file);
      if (!m) return [];
      const path = m[5]!, item = { file, path, removedAt: Date.parse(`${m[1]}:${m[2]}:${m[3]}.${m[4]}`) };
      const fallback = (AREA_CARD.exec(path.replace(/\.txt$/, ".md"))?.[1] ?? path.split("/").at(-1)!).replace(/\.(md|txt)$/, "");
      if (m[6] === "txt") return [{ ...item, name: fallback, kind: "text" }];
      try {
        const card = parseCard(path, readFileSync(join(universe.trash, file), "utf8"));
        return [{ ...item, name: card.name, id: card.id, kind: "card" }];
      } catch { return [{ ...item, name: fallback, kind: "card" }]; }
    })
    .sort((a, b) => b.removedAt - a.removedAt || Number(AREA_CARD.test(b.path)) - Number(AREA_CARD.test(a.path)));
}

/** Puts a card back where it was, or in the inbox if its area is gone or its place is taken. A draft stays a draft. Returns its path. */
export function restoreCard(universe: Universe, file: string): string {
  const item = listTrash(universe).find((t) => t.file === file && t.kind === "card");
  if (!item) throw new LoreError("This card is no longer in the trash can.");
  const { path } = item;
  const twin = item.id && universe.load().cards.find((c) => c.id === item.id);
  if (twin) throw new LoreError(`${item.name} is already in the world, with the same id: ${twin.rel}`);
  const area = /^areas\/[^/]+(?=\/)/.exec(path)?.[0], areaCard = AREA_CARD.exec(path)?.[1];
  const fits = !existsSync(universe.file(path)) && (!area || areaCard !== undefined || existsSync(universe.file(`${area}/_index.md`)));
  const name = areaCard ?? (path === "_index.md" ? "world" : path.split("/").at(-1)!.replace(/\.md$/, ""));
  const target = fits ? path : freePath(universe, `${path.startsWith("_drafts/") ? "_drafts" : "_inbox"}/${name}`);
  mkdirSync(dirname(universe.file(target)), { recursive: true });
  renameSync(join(universe.trash, file), universe.file(target));
  const removal = join(universe.trash, file.split("/")[0]!);
  if (!readdirSync(removal, { recursive: true, withFileTypes: true }).some((f) => !f.isDirectory())) rmSync(removal, { recursive: true });
  addMissingLists(universe);
  return target;
}

/** Deletes for good everything in the trash can. */
export function emptyTrash(universe: Universe) {
  rmSync(universe.trash, { recursive: true, force: true });
}
