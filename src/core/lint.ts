import { AREAS, type Card, DEFAULTS, FRIENDLY, POIS, tokens } from "./card.js";
import { areasOf, poisOf, render } from "./export.js";
import { closest } from "./similar.js";
import type { Config } from "./universe.js";

export interface Problem { level: "error" | "warning"; path?: string; message: string }

export const showProblem = (p: Problem) => (p.path ? `${p.path}: ${p.message}` : p.message);

const KNOWN = new Set([...FRIENDLY, ...Object.keys(DEFAULTS)]);

/** Consistency checks on the cards, except reference ids (see ids.ts). */
export function lint(cards: Card[], config: Config): Problem[] {
  const problems: Problem[] = [];
  const idOwner = new Map<string, string>(), keyOwners = new Map<string, string[]>();
  for (const c of cards) {
    const error = (message: string) => problems.push({ level: "error", path: c.rel, message });
    const warn = (message: string) => problems.push({ level: "warning", path: c.rel, message });

    for (const k of Object.keys(c.meta)) if (!KNOWN.has(k)) warn(`unknown field "${k}"`);
    if (c.isPoi && !c.summary) warn("no summary, so it is missing from its area's list");
    if (!c.isEntry) {
      if (!c.isPoi && !(c.isArea && c.summary)) warn("empty card, skipped by build");
      continue;
    }
    if (c.id) {
      if (idOwner.has(c.id)) error(`same id as ${idOwner.get(c.id)}`);
      idOwner.set(c.id, c.rel);
    }
    const squash = (s: string) => s.replace(/[\s,]+/g, "");
    if ((c.meta.keysRaw != null && squash(c.keysRaw) !== squash(c.keys.join()))
      || (c.meta.keysecondaryRaw != null && squash(c.secondaryRaw) !== squash(c.secondary.join()))) {
      warn("keysRaw or keysecondaryRaw does not match the keys: remove it if you changed the keys by hand");
    }
    if (!c.keys.length && !c.constant && !c.isScripted) error("no key, it will never trigger");
    const t = tokens(render(c, cards));
    if (t > config.maxTokens) warn(`~${t} tokens (limit ${config.maxTokens})`);

    const words = new Set(c.body.toLowerCase().match(/\p{L}{4,}/gu));
    for (const k of c.keys) {
      const low = k.toLowerCase();
      const owners = keyOwners.get(low) ?? [];
      keyOwners.set(low, [...owners, c.rel]);
      if (config.genericKeys.has(low)) warn(`very generic key "${k}"`);
      if (!low.includes(" ") && low.length > 3 && !words.has(low)) {
        const near = closest(low, words, 0.88);
        if (near && !near.startsWith(low) && !low.startsWith(near)) {
          warn(`key "${k}", is it a typo? The text says "${near}"`);
        }
      }
    }
    if (c.logic === "not_any" || c.logic === "not_all") {
      for (const k of c.secondary) {
        if (config.genericKeys.has(k.toLowerCase())) warn(`very generic exclusion "${k}", it blocks the entry too often`);
      }
    }
    if (c.isIndex && poisOf(c, cards).length && !c.body.includes(POIS)) {
      warn(`there are POIs but ${POIS} is missing from the text`);
    }
    if (c.isWorld && areasOf(cards).length && !c.body.includes(AREAS)) {
      warn(`there are areas but ${AREAS} is missing from the text`);
    }
  }
  for (const [k, rels] of keyOwners) {
    if (rels.length > 1) problems.push({ level: "warning", message: `key "${k}" is shared: ${rels.join(", ")}` });
  }
  const paths = new Set(cards.map((c) => c.rel));
  for (const area of new Set(cards.filter((c) => c.isPoi).map((c) => c.dir.replace(/\/?poi$/, "")))) {
    if (!paths.has(`${area}/_index.md`)) problems.push({ level: "warning", message: `${area}: area without _index.md` });
  }
  return problems;
}
