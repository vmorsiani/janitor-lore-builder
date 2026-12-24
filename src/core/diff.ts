export interface Piece { text: string; changed: boolean }

const MAX_CELLS = 4_000_000;
const wordsOf = (s: string) => s.match(/\s+|[\p{L}\p{N}\p{M}_]+|[^\s\p{L}\p{N}\p{M}_]/gu) ?? [];

/** Groups words into pieces. A lone space between two changed words counts as changed, for easier reading. */
function pieces(words: string[], kept: boolean[]): Piece[] {
  const result: Piece[] = [];
  words.forEach((text, i) => {
    const bridge = /^[ \t]+$/.test(text) && i > 0 && i < words.length - 1 && !kept[i - 1] && !kept[i + 1];
    const changed = !kept[i] || bridge, last = result.at(-1);
    if (last?.changed === changed) last.text += text;
    else result.push({ text, changed });
  });
  return result;
}

/** Compares two texts word by word: for each one, which parts are not in the other. */
export function diffWords(left: string, right: string): [left: Piece[], right: Piece[]] {
  const a = wordsOf(left), b = wordsOf(right);
  const keptA = a.map(() => false), keptB = b.map(() => false);
  let start = 0, endA = a.length, endB = b.length;
  while (start < endA && start < endB && a[start] === b[start]) keptA[start] = keptB[start++] = true;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) keptA[--endA] = keptB[--endB] = true;

  // Longest common subsequence of what remains. Huge texts are simply marked as changed.
  const width = endB - start + 1, height = endA - start + 1;
  if (width * height <= MAX_CELLS) {
    const length = new Uint32Array(width * height);
    for (let i = height - 2; i >= 0; i--) {
      for (let j = width - 2; j >= 0; j--) {
        length[i * width + j] = a[start + i] === b[start + j] ? length[(i + 1) * width + j + 1]! + 1
          : Math.max(length[(i + 1) * width + j]!, length[i * width + j + 1]!);
      }
    }
    for (let i = 0, j = 0; i < height - 1 && j < width - 1;) {
      if (a[start + i] === b[start + j]) keptA[start + i++] = keptB[start + j++] = true;
      else if (length[(i + 1) * width + j]! >= length[i * width + j + 1]!) i++;
      else j++;
    }
  }
  return [pieces(a, keptA), pieces(b, keptB)];
}
