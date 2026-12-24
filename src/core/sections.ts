/**
 * Sections: one folder of world/ for each type of card, that is for each JanitorAI tag. Also used by the page.
 * Only "character" and "location" were seen in an export. The other tags are written as JanitorAI's menu shows them,
 * in lower case. When an imported card has another spelling, it is kept and used for the next cards of its section.
 */
export interface Section { dir: string; tag: string; label: string; icon: string }

export const CHARACTERS = "characters";
export const AREAS_DIR = "areas";

export const SECTIONS: Section[] = [
  { dir: CHARACTERS, tag: "character", label: "Characters", icon: "👤" },
  { dir: AREAS_DIR, tag: "location", label: "Locations", icon: "📍" },
  { dir: "items", tag: "item", label: "Items", icon: "🎒" },
  { dir: "lore", tag: "lore", label: "Lore", icon: "📜" },
  { dir: "events", tag: "event", label: "Events", icon: "⚡" },
  { dir: "factions", tag: "faction", label: "Factions", icon: "🏛️" },
  { dir: "relationships", tag: "relationship", label: "Relationships", icon: "💞" },
  { dir: "backstory", tag: "backstory", label: "Backstory", icon: "📖" },
  { dir: "secrets", tag: "secret", label: "Secrets", icon: "🔒" },
  { dir: "magic", tag: "magic", label: "Magic", icon: "✨" },
  { dir: "technology", tag: "technology", label: "Technology", icon: "⚙️" },
  { dir: "culture", tag: "culture", label: "Culture", icon: "🎭" },
  { dir: "history", tag: "history", label: "History", icon: "🏺" },
  { dir: "important", tag: "important", label: "Important", icon: "⭐" },
];
/** Entries about the world, other than the card of the world itself. Not offered: they only come from an import. */
const WORLD_NOTES: Section = { dir: "world", tag: "world", label: "World", icon: "🌍" };

const all = [...SECTIONS, WORLD_NOTES];
export const sectionIn = (dir: string) => all.find((s) => s.dir === dir);
export const sectionOf = (tag: string) => all.find((s) => sameTag(s.tag, tag));

export const sameTag = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** These say something about a card more than what it is: another tag comes first. */
const LABELS = ["important", "secret"];

/** The position of the tag that sorts the card: the first one. -1 without tags. */
export function mainTag(tags: string[]): number {
  const first = tags.findIndex((t) => !LABELS.some((l) => sameTag(l, t)));
  return first >= 0 ? first : tags.length ? 0 : -1;
}
