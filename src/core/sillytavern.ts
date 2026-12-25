/**
 * The export to SillyTavern: a "World Info" file. Its format has no documentation, so this follows its source code
 * (public/scripts/world-info.js, newWorldInfoEntryDefinition, version 1.20.1).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BOT_FIELDS, filledPersona, GREETINGS, NOTE, PERSONA } from "./bot-fields.js";
import { imagePath, listBots } from "./bots.js";
import { type Card, DEFAULTS, LoreError, type Meta, sameValue, tokens } from "./card.js";
import { isOn, ordered, toJson } from "./export.js";
import { lint, type Problem } from "./lint.js";
import { folderName, sillyTavernFile } from "./names.js";
import { withCharacter } from "./png.js";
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
  /** The cards and the bot that use the pronouns of JanitorAI, which SillyTavern sends as they are without an extension. */
  pronouns: { name: string; macros: string[] }[];
}

const PRONOUNS = /\{\{\s*(?:sub|obj|poss|poss_p|ref)\s*\}\}/gi;

function pronounsIn(name: string, text: string): SillyTavernResult["pronouns"] {
  const macros = [...new Set(text.match(PRONOUNS)?.map((m) => m.replace(/\s/g, "").toLowerCase()))];
  return macros.length ? [{ name, macros }] : [];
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

/** The World Info, without writing it. `leftOut` is the path of a card that does not get its entry. */
function worldInfo(universe: Universe, chain: boolean, leftOut?: string): SillyTavernResult {
  const cards = universe.loadAll(), config = universe.config(), exported = ordered(cards).filter((c) => c.rel !== leftOut);
  const entries = exported.map((c, i) => toJson(c, i + 1, cards));
  const byOrder = entries.map((_, i) => i)
    .sort((a, b) => Number(entries[a]!.insertion_order) - Number(entries[b]!.insertion_order));
  const fileName = sillyTavernFile(config.name);
  const result: SillyTavernResult = {
    fileName, out: join(universe.root, "dist", "sillytavern", fileName),
    count: entries.length, disabled: exported.filter((c) => !isOn(c, cards)).length,
    tokens: entries.reduce((sum, e) => sum + tokens(e.content as string), 0),
    errors: lint(cards, config).filter((p) => p.level === "error"),
    notKept: exported.flatMap((c) => lostFrom(c).map((message) => ({ path: c.rel, message }))),
    pronouns: exported.flatMap((c, i) => pronounsIn(c.name, String(entries[i]!.content))),
  };
  if (result.errors.length) return result;
  const world = Object.fromEntries(entries.map((e, i) => [i, toWorldInfo(e, i, byOrder.indexOf(i) + 1, chain)]));
  result.json = JSON.stringify({ entries: world }, null, 2) + "\n";
  return result;
}

/** Unlike the one to JanitorAI, this export changes nothing in the ids nor in what the next import compares with. */
export function buildSillyTavern(universe: Universe, chain = false): SillyTavernResult {
  const result = worldInfo(universe, chain);
  if (!result.json) return result;
  if (!result.count) throw new LoreError("No card has a text: nothing to export.");
  writeAtomic(result.out, result.json);
  return result;
}

export interface BotExport extends Omit<SillyTavernResult, "out"> {
  /** For a bot with an image: that image with the character inside, in base64. */
  png?: { fileName: string; data: string };
}

/** An entry as SillyTavern itself writes it inside a character (convertWorldInfoToCharacterBook). */
function toBookEntry(e: Meta): Meta {
  return {
    id: e.uid, keys: e.key, secondary_keys: e.keysecondary, comment: e.comment, content: e.content,
    constant: e.constant, selective: e.selective, insertion_order: e.order, enabled: !e.disable,
    position: "before_char", use_regex: true,
    extensions: {
      position: e.position, display_index: e.displayIndex, probability: e.probability, useProbability: e.useProbability,
      depth: e.depth, selectiveLogic: e.selectiveLogic, outlet_name: e.outletName, role: e.role, vectorized: e.vectorized,
      group: e.group, group_override: e.groupOverride, group_weight: e.groupWeight, use_group_scoring: e.useGroupScoring,
      exclude_recursion: e.excludeRecursion, prevent_recursion: e.preventRecursion, delay_until_recursion: e.delayUntilRecursion,
      scan_depth: e.scanDepth, match_whole_words: e.matchWholeWords, case_sensitive: e.caseSensitive,
      automation_id: e.automationId, sticky: e.sticky, cooldown: e.cooldown, delay: e.delay, triggers: e.triggers, ignore_budget: e.ignoreBudget,
      match_persona_description: e.matchPersonaDescription, match_character_description: e.matchCharacterDescription,
      match_character_personality: e.matchCharacterPersonality, match_character_depth_prompt: e.matchCharacterDepthPrompt,
      match_scenario: e.matchScenario, match_creator_notes: e.matchCreatorNotes,
    },
  };
}

/**
 * A character file (chara_card_v2) for SillyTavern, with the lorebook inside if asked. `ownCard` is the path of the card
 * about the same character: its entry is left out, since it would repeat the description. What is inside it stays.
 */
export function exportBot(universe: Universe, file: string, withLorebook: boolean, chain = false, ownCard?: string): BotExport {
  const bot = listBots(universe).bots.find((b) => b.file === file);
  if (!bot) throw new LoreError(`${file} is no longer there, or cannot be read.`);
  const lorebook = withLorebook ? worldInfo(universe, chain, ownCard) : undefined;
  const result: BotExport = {
    fileName: `${folderName(bot.name) || "bot"}.json`, count: lorebook?.count ?? 0, disabled: lorebook?.disabled ?? 0,
    tokens: lorebook?.tokens ?? 0, errors: lorebook?.errors ?? [], notKept: lorebook?.notKept ?? [],
    pronouns: [
      // Not the notes of the creator, which the model does not get.
      ...pronounsIn(`${bot.name} (bot)`, [...BOT_FIELDS.filter((f) => f.key !== "creator_notes").map((f) => bot.fields[f.key] ?? ""), ...((bot.fields[GREETINGS] as string[] | null | undefined) ?? [])].join("\n")),
      ...(lorebook?.pronouns ?? []),
    ],
  };
  if (lorebook && !lorebook.json) return result;
  const text = (key: string) => String(bot.fields[key] ?? "");
  const main = { name: bot.name, ...Object.fromEntries(["description", "personality", "scenario", "first_mes", "mes_example"].map((k) => [k, text(k)])) };
  const entries = lorebook && Object.values(JSON.parse(lorebook.json!).entries as Record<string, Meta>);
  // SillyTavern replaces the world of the same name: without a card, it must not take the place of the whole one.
  const world = universe.config().name, bookName = ownCard === undefined ? world : `${world} for ${bot.name}`;
  const persona = filledPersona(text(PERSONA));
  const notes = [text("creator_notes"), ...(persona ? [`## Recommended persona\n\n${persona}`] : [])].filter(Boolean).join("\n\n");
  const character = {
    ...main, // the first version of the format, read by other tools
    spec: "chara_card_v2", spec_version: "2.0",
    data: {
      ...main,
      creator_notes: notes, system_prompt: text("system_prompt"), post_history_instructions: text("post_history_instructions"),
      alternate_greetings: bot.fields[GREETINGS] ?? [], tags: [], creator: "", character_version: "",
      // 4 messages before the end, as the system: the defaults of SillyTavern.
      extensions: text(NOTE).trim() ? { depth_prompt: { prompt: text(NOTE), depth: 4, role: "system" } } : {},
      ...(entries?.length && { character_book: { name: bookName, extensions: {}, entries: entries.map(toBookEntry) } }),
    },
  };
  const json = JSON.stringify(character, null, 2) + "\n", image = bot.image && readFileSync(imagePath(universe, file));
  return { ...result, json, ...(image && { png: { fileName: result.fileName.replace(/\.json$/, ".png"), data: withCharacter(image, json).toString("base64") } }) };
}
