/** The cards that a text talks about: nothing to write, their names are enough. Also used by the page. */

export interface Named { path: string; name: string; keys: string[] }

const escape = (text: string) => text.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");
/** One of these words or names, whole, the longest first: "Harbor Master" does not name the Harbor. */
const anyOf = (terms: string[], flags: string) =>
  new RegExp(`(?<![\\p{L}\\p{N}_])(?:${[...terms].sort((a, b) => b.length - a.length).map(escape).join("|")})(?![\\p{L}\\p{N}_])`, flags);

const hasCapital = (text: string) => text !== text.toLowerCase();
const startsWithCapital = (text: string) => hasCapital([...text][0] ?? "");
const startsSentence = (before: string) => /(?:^|[.!?…:"“«\n#*-])\s*$/.test(before);

/** Whether these letters, found in a text after `before`, are used as the name of a card, and not as an everyday word. */
function isNamed(term: string, isKey: boolean, found: string, before: string): boolean {
  if (term.toLowerCase() === term.toUpperCase()) return true; // a script without capitals
  if (term.includes(" ") && (!isKey || hasCapital(term))) return true;
  if (!isKey) return !hasCapital(term) || startsWithCapital(found);
  // A key like "ferryman" or "Coffee" is often an everyday word. As a name, it has a capital in the middle of a sentence.
  return startsWithCapital(found) && !startsSentence(before);
}

/** Prepares the search for these cards. The result gives the paths of those that a text names, in the order of the text. */
export function mentionFinder(cards: Named[], genericKeys: Iterable<string>): (text: string) => string[] {
  const generic = new Set(genericKeys), terms = new Map<string, { path: string; term: string; isKey: boolean }[]>();
  const add = (path: string, term: string, isKey: boolean) => {
    const low = term.trim().toLowerCase();
    if (low) terms.set(low, [...(terms.get(low) ?? []), { path, term: term.trim(), isKey }]);
  };
  for (const { path, name, keys } of cards) {
    add(path, name, false);
    for (const key of keys) if (!key.startsWith("/") && !generic.has(key.trim().toLowerCase())) add(path, key, true);
  }
  if (!terms.size) return () => [];
  const pattern = anyOf([...terms.keys()], "giu");
  return (text) => {
    const found = new Set<string>();
    for (const m of text.matchAll(pattern)) {
      for (const { path, term, isKey } of terms.get(m[0].toLowerCase()) ?? []) {
        if (!found.has(path) && isNamed(term, isKey, m[0], text.slice(Math.max(0, m.index - 20), m.index))) found.add(path);
      }
    }
    return [...found];
  };
}

export interface Renamed { text: string; /** What is around each place, before the change. */ places: { before: string; after: string }[] }

/** Replaces a name in a text, only when it is written exactly so. `others` are the other names, which may contain it. */
export function replaceName(text: string, from: string, to: string, others: string[]): Renamed {
  const places: Renamed["places"] = [];
  if (!from.trim() || from === to) return { text, places };
  const next = text.replace(anyOf([...new Set([from, to, ...others].filter((n) => n.trim()))], "gu"), (found, at: number) => {
    if (found !== from) return found;
    places.push({ before: text.slice(Math.max(0, at - 40), at), after: text.slice(at + from.length, at + from.length + 40) });
    return to;
  });
  return { text: next, places };
}
