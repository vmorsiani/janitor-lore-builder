/**
 * Types of cards, that is JanitorAI tags. Each one has a section: a folder of world/. Also used by the page.
 * Only "character" and "location" were seen in an export. The other tags are written as JanitorAI's menu shows them,
 * in lower case. When an imported card has another spelling, it is kept and used for the next cards of its section.
 */
export interface Section { dir: string; tag: string; label: string; icon: string }

export const CHARACTERS = "characters";
export const LOCATIONS = "locations";

export const SECTIONS: Section[] = [
  { dir: CHARACTERS, tag: "character", label: "Characters", icon: "👤" },
  { dir: LOCATIONS, tag: "location", label: "Locations", icon: "📍" },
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

/** Tags with another main tag. The others stay. */
export function withMainTag(tags: string[], tag: string): string[] {
  const main = mainTag(tags);
  if (main < 0) return [tag];
  return sameTag(tags[main]!, tag) ? tags : tags.flatMap((t, i) => (i === main ? [tag] : sameTag(t, tag) ? [] : [t]));
}

/** How to show a card with these tags. `rank` sorts the types. */
export function typeOf(tags: string[]): { icon: string; label: string; rank: number } {
  const tag = tags[mainTag(tags)]?.trim();
  if (!tag) return { icon: "📄", label: "Others", rank: all.length + 1 };
  const section = sectionOf(tag);
  return section ? { icon: section.icon, label: section.label, rank: all.indexOf(section) }
    : { icon: "🏷️", label: tag.charAt(0).toUpperCase() + tag.slice(1), rank: all.length };
}

/** Placeholders for a generated list: {{children}} for everything directly inside the card, {{children:item}} for one type. */
export const LIST = /\{\{\s*children\s*(?::([^{}]*))?\}\}/i;
export const listOf = (tag: string) => `{{children:${tag}}}`;

/** Whether cards with these tags are of the type written in a placeholder: a tag, or the name of its section. */
export function isOfType(tags: string[], type: string): boolean {
  const tag = tags[mainTag(tags)];
  if (tag === undefined) return false;
  const section = sectionNamed(type);
  return sameTag(tag, type) || (section !== undefined && section === sectionOf(tag));
}
export const sectionNamed = (type: string) => all.find((s) => [s.tag, s.dir, s.label].some((name) => sameTag(name, type)));
