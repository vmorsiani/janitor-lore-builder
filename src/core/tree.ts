/**
 * Paths in world/, also used by the page. A card is a file, and what is inside it is in the folder of the same name:
 * locations/harbor.md contains locations/harbor/old-pier.md, which can itself contain other cards.
 * The first folder is the section, the inbox or the drafts.
 */
export const WORLD_CARD = "_index.md";
export const INBOX = "_inbox";
export const DRAFTS = "_drafts";

export const folderOf = (path: string) => path.split("/").slice(0, -1).join("/");
/** The first folder, "" for a file at the root of world/. */
export const topOf = (path: string) => (path.includes("/") ? path.split("/")[0]! : "");
/** The folder for what is inside a card. */
export const insideOf = (card: string) => card.replace(/\.md$/, "");
/** The card that contains this one, whether its file exists or not. Undefined for a card directly in its section. */
export const parentOf = (path: string) => (path.split("/").length > 2 ? `${folderOf(path)}.md` : undefined);
/** The cards around this one, the closest first. */
export function ancestorsOf(path: string): string[] {
  const parent = parentOf(path);
  return parent ? [parent, ...ancestorsOf(parent)] : [];
}
export const isInside = (path: string, card: string) => path.startsWith(`${insideOf(card)}/`);
/** Whether a destination is a card, and not a section, the inbox or the drafts. */
export const isCardPath = (to: string) => to.endsWith(".md");
/** Where a card is, as a destination: the card that contains it, or its first folder. */
export const placeOf = (path: string) => parentOf(path) ?? folderOf(path);
