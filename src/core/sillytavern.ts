/**
 * The export to SillyTavern: a "World Info" file. Its format has no documentation, so this follows its source code
 * (public/scripts/world-info.js, newWorldInfoEntryDefinition, version 1.20.1).
 */
import { join } from "node:path";
import { type Card, DEFAULTS, LoreError, type Meta, sameValue, tokens } from "./card.js";
import { isOn, ordered, toJson } from "./export.js";
import { lint, type Problem } from "./lint.js";
import { folderName } from "./names.js";
import { type Universe, writeAtomic } from "./universe.js";

export interface SillyTavernResult {
  /** The exported JSON, missing if the export failed. */
  json?: string;
  /** SillyTavern names the world after the file. */
  fileName: string;
  /** Where a copy was written. */
  out: string;
  count: number;
  disabled: number;
  tokens: number;
  errors: Problem[];
  /** What SillyTavern has no equivalent for. */
  notKept: { path: string; message: string }[];
}

/** `order` is the place in the prompt: the highest is the closest to the end, as `insertion_order` on JanitorAI. */
function toWorldInfo(entry: Meta, uid: number, order: number, chain: boolean): Meta {
  return {
    uid, displayIndex: uid,
    comment: entry.name, addMemo: true,
    content: entry.content,
    key: entry.key, keysecondary: entry.keysecondary,
    selective: true, selectiveLogic: entry.selectiveLogic,
    constant: entry.constant, disable: !entry.enabled,
    order, position: 0,
    caseSensitive: entry.case_sensitive, matchWholeWords: entry.matchWholeWords,
    probability: entry.probability, useProbability: true,
    group: entry.inclusionGroupRaw, groupOverride: entry.prioritizeInclusion, groupWeight: entry.groupWeight,
    delay: entry.minMessages || null,
    // Whether its text can trigger other entries, as SillyTavern does by default.
    preventRecursion: !chain, excludeRecursion: false, delayUntilRecursion: 0,
    // The defaults of SillyTavern.
    vectorized: false, ignoreBudget: false, depth: 4, role: 0, outletName: "", automationId: "",
    scanDepth: null, useGroupScoring: null, sticky: null, cooldown: null, triggers: [],
    matchPersonaDescription: false, matchCharacterDescription: false, matchCharacterPersonality: false,
    matchCharacterDepthPrompt: false, matchScenario: false, matchCreatorNotes: false,
  };
}

function lostFrom(card: Card): string[] {
  const moved = ["placement", "placementPosition"].some((k) => k in card.meta && !sameValue(card.meta[k], DEFAULTS[k]));
  return [
    ...(card.isScripted ? ["its activation script, only its keys trigger it"] : []),
    ...(moved ? ["its placement"] : []),
  ];
}

/** Unlike the one to JanitorAI, this export changes nothing in the ids nor in what the next import compares with. */
export function buildSillyTavern(universe: Universe, chain = false): SillyTavernResult {
  const cards = universe.loadAll(), config = universe.config(), exported = ordered(cards);
  const entries = exported.map((c, i) => toJson(c, i + 1, cards));
  const byOrder = entries.map((_, i) => i)
    .sort((a, b) => Number(entries[a]!.insertion_order) - Number(entries[b]!.insertion_order));
  const fileName = `${folderName(config.name) || "world"}.json`;
  const result: SillyTavernResult = {
    fileName, out: join(universe.root, "dist", "sillytavern", fileName),
    count: entries.length, disabled: exported.filter((c) => !isOn(c, cards)).length,
    tokens: entries.reduce((sum, e) => sum + tokens(e.content as string), 0),
    errors: lint(cards, config).filter((p) => p.level === "error"),
    notKept: exported.flatMap((c) => lostFrom(c).map((message) => ({ path: c.rel, message }))),
  };
  if (result.errors.length) return result;
  if (!entries.length) throw new LoreError("No card has a text: nothing to export.");
  const world = Object.fromEntries(entries.map((e, i) => [i, toWorldInfo(e, i, byOrder.indexOf(i) + 1, chain)]));
  result.json = JSON.stringify({ entries: world }, null, 2) + "\n";
  writeAtomic(result.out, result.json);
  return result;
}
