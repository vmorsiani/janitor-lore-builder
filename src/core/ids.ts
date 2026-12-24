import type { Card } from "./card.js";
import type { Problem } from "./lint.js";
import type { KnownIds } from "./universe.js";

/** Compares the cards with the reference: changed or erased ids, and missing ones. */
export function idProblems(cards: Card[], known: KnownIds): { changed: Problem[]; gone: Problem[] } {
  const here = new Set(cards.map((c) => c.id).filter(Boolean));
  const changed: Problem[] = [], gone: Problem[] = [];
  for (const [id, ref] of Object.entries(known)) {
    if (here.has(id)) continue;
    const twin = cards.find((c) => !(c.id && c.id in known)
      && (ref.path !== undefined ? c.rel === ref.path : c.isEntry && c.name === ref.name));
    if (twin) {
      const now = twin.id ? `replaced with ${twin.id}` : "erased";
      changed.push({ level: "error", path: twin.rel, message: `id ${now}, restore "id: ${id}"` });
    } else {
      gone.push({ level: "error", message: `"${ref.name}": id ${id} is gone, was its card deleted?` });
    }
  }
  return { changed, gone };
}
