import { type Card, tokens } from "./card.js";
import { isOn, ordered, render } from "./export.js";

export interface SimHit {
  path: string;
  name: string;
  tokens: number;
  /** false: a key matched, but the secondary keys block the entry. */
  triggered: boolean;
  keys: string[];
  secondary: string[];
  constant: boolean;
  /** The entry also has a script or a special mode, which is not simulated. */
  scripted: boolean;
}

/** Whether a key of the card comes up in a text. */
export function matches(key: string, text: string, card: Card): boolean {
  let pattern = key.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");
  if (card.meta.matchWholeWords ?? true) pattern = `(?<![\\p{L}\\p{N}_])${pattern}(?![\\p{L}\\p{N}_])`;
  return new RegExp(pattern, card.meta.case_sensitive ? "u" : "iu").test(text);
}

/** Which entries a message triggers, and why. */
export function simulate(text: string, cards: Card[]): { hits: SimHit[]; total: number } {
  const hits: SimHit[] = [];
  for (const c of ordered(cards)) {
    if (!isOn(c, cards)) continue;
    const keys = c.keys.filter((k) => matches(k, text, c));
    if (!keys.length && !c.constant) continue;
    const secondary = c.secondary.filter((k) => matches(k, text, c));
    const triggered = c.constant || !c.secondary.length || {
      and_any: secondary.length > 0, not_any: secondary.length === 0,
      and_all: secondary.length === c.secondary.length, not_all: secondary.length < c.secondary.length,
    }[c.logic];
    hits.push({ path: c.rel, name: c.name, tokens: tokens(render(c, cards)), triggered, keys, secondary, constant: c.constant, scripted: c.isScripted });
  }
  return { hits, total: hits.reduce((sum, h) => sum + (h.triggered ? h.tokens : 0), 0) };
}
