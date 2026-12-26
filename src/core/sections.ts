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

/** Headings to fill in, for the text of a card of some types. */
export interface Heading { title: string; hint: string }
const HEADINGS: Record<string, Heading[]> = {
  character: [
    { title: "Identity", hint: "who they are, their age, role and past" },
    { title: "Appearance", hint: "face, build, clothes, what one notices first" },
    { title: "Voice & behavior", hint: "how they talk, their habits, what they do under pressure" },
    { title: "Ties", hint: "who matters to them, and why" },
  ],
  location: [
    { title: "Overview", hint: "what it is, where it is, its size and age" },
    { title: "Atmosphere", hint: "what one sees, hears and smells, by day and by night" },
    { title: "People", hint: "who lives, works or meets there" },
    { title: "What happens here", hint: "daily life, customs, trouble" },
  ],
};
const TITLES = new Set(Object.values(HEADINGS).flat().map((h) => h.title.toLowerCase()));

/** The headings offered for a card with these tags. Empty for most types. */
export const headingsFor = (tags: string[]): Heading[] => HEADINGS[sectionOf(tags[mainTag(tags)] ?? "")?.tag ?? ""] ?? [];

const titleIn = (line: string) => /^##\s+(.*?)\s*$/.exec(line)?.[1]?.toLowerCase();

/** The text cut before each heading offered above. The first part is what comes before them. */
function parts(text: string): { title?: string; start: number; end: number; empty: boolean }[] {
  const found: { title?: string; start: number; end: number; empty: boolean }[] = [{ start: 0, end: text.length, empty: false }];
  for (const m of text.matchAll(/^#{1,2}\s.*$/gm)) {
    const title = titleIn(m[0]);
    found.at(-1)!.end = m.index;
    found.push({ ...(title !== undefined && TITLES.has(title) && { title }), start: m.index, end: text.length, empty: false });
  }
  for (const p of found) p.empty = p.title !== undefined && !text.slice(p.start, p.end).replace(/^.*/, "").trim();
  return found;
}

/** The headings offered above that are in the text, in lower case, and whether nothing is written under them. */
export const headingsIn = (text: string) => new Map(parts(text).flatMap((p) => (p.title === undefined ? [] : [[p.title, p.empty] as const])));

/** The text without the headings offered above that nobody filled in. Any other text is returned as it is. */
export function withoutEmptyHeadings(text: string): string {
  const all = parts(text);
  return all.some((p) => p.empty) ? all.filter((p) => !p.empty).map((p) => text.slice(p.start, p.end)).join("").trim() : text;
}

/** The headings to write under: those offered above that are in the text or, without any text, those offered for these tags. */
export function headingsToFill(text: string, tags: string[]): Heading[] {
  const there = [...headingsIn(text).keys()], known = Object.values(HEADINGS).flat();
  if (there.length) return there.map((title) => known.find((h) => h.title.toLowerCase() === title)!);
  return text.replace(new RegExp(LIST, "gi"), "").trim() ? [] : headingsFor(tags);
}

/** Writes these headings the way they are offered above, when a line has only one of them in another form, such as **Overview:** */
export function withHeadings(text: string, headings: Heading[]): string {
  return text.replace(/^[ \t]*(#{1,6}[ \t]+)?(\*\*|__)?([^\n*_]+?):?(\*\*|__)?:?[ \t]*$/gm, (line, hashes, bold, title: string) => {
    const heading = headings.find((h) => h.title.toLowerCase() === title.trim().toLowerCase());
    return heading && (hashes || bold) ? `## ${heading.title}` : line;
  });
}

/** What is written before the first heading, without the lists. */
export const beforeHeadings = (text: string) => text.slice(0, parts(text)[0]!.end).replace(new RegExp(LIST, "gi"), "").trim();

/** Adds the missing headings at the end. `cursor` is where to write under the first one. */
export function addHeadings(text: string, headings: Heading[]): { text: string; cursor: number } {
  const there = headingsIn(text), missing = headings.filter((h) => !there.has(h.title.toLowerCase()));
  const before = text.trim() ? `${text.trimEnd()}\n\n` : "";
  if (!missing.length) return { text, cursor: text.length };
  return { text: before + missing.map((h) => `## ${h.title}\n`).join("\n\n"), cursor: before.length + `## ${missing[0]!.title}\n`.length };
}

/** Adds a list at the end, or before the headings offered above so that it does not become part of the last one. */
export function addList(text: string, list: string): string {
  const first = parts(text).find((p) => p.title !== undefined);
  if (!first) return `${text}\n\n${list}`;
  const before = text.slice(0, first.start).trimEnd();
  return `${before && `${before}\n\n`}${list}\n\n${text.slice(first.start)}`;
}
