/** The trash can: .trash/, next to world/ and thus never exported. Files are in <time of removal>/<path in world/>. */
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { parseBot } from "./bots.js";
import { Card, compare, LoreError, parseCard, sameValue } from "./card.js";
import { addMissingLists, freePath, moveFile, withTags } from "./edit.js";
import { DRAFTS, INBOX, insideOf, isInside, parentOf, topOf, WORLD_CARD } from "./tree.js";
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
  /** "text": a version of a text that was not kept during an import. It cannot be restored as a card. "bot": see restoreBot. */
  kind: "card" | "text" | "bot";
  /** How many of the other items were inside it, and removed with it. */
  inside: number;
}

const removalOf = (file: string) => file.split("/")[0]!;
/** What was inside a card and removed with it. */
const removedWith = (item: { file: string; path: string }, all: Omit<Trashed, "inside">[]) =>
  all.filter((t) => t.kind === "card" && removalOf(t.file) === removalOf(item.file) && isInside(t.path, item.path));

/** What is in the trash can, latest first. */
export function listTrash(universe: Universe): Trashed[] {
  if (!existsSync(universe.trash)) return [];
  const items = readdirSync(universe.trash, { recursive: true, withFileTypes: true }).filter((f) => f.isFile())
    .map((f) => join(f.parentPath, f.name).slice(universe.trash.length + 1).replaceAll("\\", "/"))
    .flatMap((file): Omit<Trashed, "inside">[] => {
      const m = /^(\d{4}-\d\d-\d\dT\d\d)-(\d\d)-(\d\d)-(\d{3}Z)\/(.+\.(md|txt|yaml))$/.exec(file);
      if (!m) return [];
      const path = m[5]!, item = { file, path, removedAt: Date.parse(`${m[1]}:${m[2]}:${m[3]}.${m[4]}`) };
      const fallback = path.split("/").at(-1)!.replace(/\.(md|txt|yaml)$/, "");
      if (m[6] === "txt") return [{ ...item, name: fallback, kind: "text" }];
      if (m[6] === "yaml") {
        let name = fallback;
        try { name = parseBot(path, readFileSync(join(universe.trash, file), "utf8")).name; } catch { /* unreadable */ }
        return [{ ...item, name, kind: "bot" }];
      }
      try {
        const card = parseCard(path, readFileSync(join(universe.trash, file), "utf8"));
        return [{ ...item, name: card.name, id: card.id, kind: "card" }];
      } catch { return [{ ...item, name: fallback, kind: "card" }]; }
    })
    .sort((a, b) => b.removedAt - a.removedAt || compare(a.path, b.path)); // a card comes before what is inside it
  return items.map((t) => ({ ...t, inside: t.kind === "card" ? removedWith(t, items).length : 0 }));
}

/**
 * Puts a card back where it was, or in the inbox if the card that contained it is gone or its place is taken.
 * A draft stays a draft. With `withInside`, what was inside it and removed with it comes back too. Returns its path.
 */
export function restoreCard(universe: Universe, file: string, withInside = false): string {
  const items = listTrash(universe), item = items.find((t) => t.file === file && t.kind === "card");
  if (!item) throw new LoreError("This card is no longer in the trash can.");
  const { path } = item, { cards } = universe.load();
  const twinOf = (t: Trashed) => t.id && cards.find((c) => c.id === t.id);
  const twin = twinOf(item);
  if (twin) throw new LoreError(`${item.name} is already in the world, with the same id: ${twin.rel}`);
  const parent = parentOf(path);
  const fits = !existsSync(universe.file(path)) && (!parent || existsSync(universe.file(parent)));
  const name = path === WORLD_CARD ? "world" : insideOf(path.split("/").at(-1)!);
  const target = fits ? path : freePath(universe, `${topOf(path) === DRAFTS ? DRAFTS : INBOX}/${name}`);
  putBack(universe, item, target);
  for (const t of withInside ? removedWith(item, items) as Trashed[] : []) {
    if (twinOf(t)) continue;
    const to = insideOf(target) + t.path.slice(insideOf(path).length);
    putBack(universe, t, existsSync(universe.file(to)) ? freePath(universe, insideOf(to)) : to);
  }
  const removal = join(universe.trash, removalOf(file));
  if (!readdirSync(removal, { recursive: true, withFileTypes: true }).some((f) => !f.isDirectory())) rmSync(removal, { recursive: true });
  addMissingLists(universe);
  return target;
}

/** Moves a file out of the trash can. The card keeps the tags that its section implied. */
function putBack(universe: Universe, item: Trashed, target: string) {
  moveFile(join(universe.trash, item.file), universe.file(target));
  const { tags } = parseCard(item.path, universe.read(target)), { meta, body } = parseCard(target, universe.read(target));
  const kept = withTags(meta, tags, target);
  if (!sameValue(kept, meta)) universe.save(new Card(target, kept, body));
}

/** Deletes for good everything in the trash can. */
export function emptyTrash(universe: Universe) {
  rmSync(universe.trash, { recursive: true, force: true });
}
