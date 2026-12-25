import type { Card } from "./card.js";
import type { Problem } from "./lint.js";
import type { KnownIds, Universe } from "./universe.js";

/** Compares the cards with the reference: changed or erased ids, and missing ones. An unreadable card is not gone. */
export function idProblems(cards: Card[], known: KnownIds, unreadable: string[] = []): { changed: Problem[]; gone: Problem[] } {
  const here = new Set(cards.map((c) => c.id).filter(Boolean));
  const changed: Problem[] = [], gone: Problem[] = [];
  for (const [id, ref] of Object.entries(known)) {
    if (here.has(id)) continue;
    const twin = cards.find((c) => !(c.id && c.id in known)
      && (ref.path !== undefined ? c.rel === ref.path : c.isEntry && c.name === ref.name));
    if (twin) {
      const now = twin.id ? `replaced with ${twin.id}` : "erased";
      changed.push({ level: "error", path: twin.rel, message: `id ${now}, restore "id: ${id}"` });
    } else if (ref.path === undefined || !unreadable.includes(ref.path)) {
      gone.push({ level: "error", message: `The card "${ref.name}" is gone. Did you delete it on purpose?`, goneId: id });
    }
  }
  return { changed, gone };
}

/** Settles that one card was deleted on purpose: its id is no longer expected. The other ones still are. */
export function acceptGone(universe: Universe, id: string) {
  const known = universe.knownIds();
  if (!idProblems(universe.loadAll(), known).gone.some((p) => p.goneId === id)) return; // it is back, or already settled
  delete known[id];
  universe.writeIds(known);
}
