/** The card of the world about the same character as a bot. The card remembers its bots, so both can be renamed or moved. */
import { type Bot, listBots } from "./bots.js";
import { Card, LoreError, slug } from "./card.js";
import { createCard, freePath, linkToBot } from "./edit.js";
import { CHARACTERS } from "./sections.js";
import { restoreCard } from "./trash.js";
import type { Universe } from "./universe.js";

/**
 * Makes a character card from the description of a bot, once: later changes on one side do not reach the other.
 * With `trashed`, puts that card back from the trash can instead. Returns its path.
 */
export function cardFromBot(universe: Universe, file: string, trashed?: string): string {
  const bot = listBots(universe).bots.find((b) => b.file === file);
  if (!bot) throw new LoreError(`${file} is no longer there.`);
  const path = trashed === undefined ? create(universe, bot) : restoreCard(universe, trashed, true);
  linkToBot(universe, path, file);
  return path;
}

function create(universe: Universe, bot: Bot): string {
  const name = bot.name.trim(), file = freePath(universe, `${CHARACTERS}/${slug(name)}`);
  const path = createCard(universe, { name, to: CHARACTERS, file });
  const card = universe.loadAll().find((c) => c.rel === path)!;
  // In the lorebook, {{char}} is whoever one chats with.
  const text = String(bot.fields.description ?? "").replace(/\{\{\s*char\s*\}\}/gi, () => name)
    .replaceAll(`${name} is ${name}`, () => name).trim(); // "{{char}} is Odile Marsh, 61…"
  universe.save(new Card(path, card.meta, text));
  return path;
}
