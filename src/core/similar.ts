/** Number of shared characters: longest common block, then recurse on each side (Ratcliff-Obershelp). */
function matching(a: string, b: string): number {
  let best = 0, endA = 0, endB = 0;
  let row = new Array<number>(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    const next = new Array<number>(b.length + 1).fill(0);
    for (let j = 1; j <= b.length; j++) {
      if (a[i - 1] !== b[j - 1]) continue;
      next[j] = row[j - 1]! + 1;
      if (next[j]! > best) { best = next[j]!; endA = i; endB = j; }
    }
    row = next;
  }
  if (!best) return 0;
  return best + matching(a.slice(0, endA - best), b.slice(0, endB - best)) + matching(a.slice(endA), b.slice(endB));
}

/** The closest word, if its similarity (0 to 1) reaches `cutoff`. */
export function closest(word: string, candidates: Iterable<string>, cutoff: number): string | undefined {
  let best: string | undefined, score = cutoff;
  for (const c of candidates) {
    const total = c.length + word.length;
    if (2 * Math.min(c.length, word.length) / total < score) continue;
    const ratio = 2 * matching(c, word) / total;
    if (ratio > score || (ratio === score && (best === undefined || c > best))) { best = c; score = ratio; }
  }
  return best;
}
