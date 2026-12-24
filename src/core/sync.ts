import { existsSync, readFileSync } from "node:fs";
import type { Card, Meta } from "./card.js";
import { hash, type Universe, writeAtomic } from "./universe.js";

/** An entry as it was exported or imported, to tell later which side changed. */
export interface Known {
  entry: Meta;
  /** The card's file at that time, for entries that had no id yet. */
  path?: string;
  /** What each placeholder of the text was replaced with. */
  lists?: Record<string, string>;
}
/** One export or import: its entries, in lorebook order. */
export type Snapshot = Known[];

/** dist/sync.json: each version of an entry is stored once. */
interface Stored { entries: Record<string, Known>; snapshots: string[][] }

const MAX_SNAPSHOTS = 200;

/**
 * The versions that may be online: the last import, or else the first export, then the later exports.
 * Exports are all kept because the user may copy the JSON without uploading it.
 */
export function snapshots(universe: Universe): Snapshot[] {
  if (existsSync(universe.sync)) {
    const { entries, snapshots } = JSON.parse(readFileSync(universe.sync, "utf8")) as Stored;
    return snapshots.map((s) => s.map((key) => entries[key]!));
  }
  if (!existsSync(universe.out)) return [];
  return [(JSON.parse(readFileSync(universe.out, "utf8")) as Meta[]).map((entry) => ({ entry }))];
}

function write(universe: Universe, all: Snapshot[]) {
  const stored: Stored = { entries: {}, snapshots: [] };
  for (const s of all) {
    const keys = s.map((known) => {
      const key = hash(JSON.stringify(known));
      stored.entries[key] = known;
      return key;
    });
    if (JSON.stringify(keys) !== JSON.stringify(stored.snapshots.at(-1))) stored.snapshots.push(keys);
  }
  // The first one is the last version known to be online: never drop it.
  if (stored.snapshots.length > MAX_SNAPSHOTS) stored.snapshots.splice(1, stored.snapshots.length - MAX_SNAPSHOTS);
  const used = new Set(stored.snapshots.flat());
  for (const key of Object.keys(stored.entries)) if (!used.has(key)) delete stored.entries[key];
  writeAtomic(universe.sync, JSON.stringify(stored) + "\n");
}

export const recordExport = (universe: Universe, exported: Snapshot) => write(universe, [...snapshots(universe), exported]);
/** What was just imported is what is online: earlier versions no longer matter. */
export const recordImport = (universe: Universe, imported: Snapshot) => write(universe, [imported]);

/** The version of a card in a snapshot: by id, or by file then by name for entries that had no id. */
export function knownAs(snapshot: Snapshot, card: Card, onlineId?: string): Known | undefined {
  const byId = snapshot.find((k) => k.entry.id && (k.entry.id === onlineId || k.entry.id === card.id));
  if (byId) return byId;
  const newer = snapshot.filter((k) => !k.entry.id);
  const named = newer.filter((k) => k.entry.name === card.name);
  return newer.find((k) => k.path === card.rel) ?? (named.length === 1 ? named[0] : undefined);
}

/** Line breaks as they are in a card. */
export const clean = (text: unknown) => String(text ?? "").replace(/\r\n?/g, "\n").trim();

/**
 * Puts the placeholders back in a text where they had been replaced with their list.
 * Undefined if a list cannot be found, because it was itself edited. `template` is a text with the placeholders.
 */
export function restoreLists(text: string, lists: Record<string, string>, template: string): string | undefined {
  let result: string | undefined = clean(text);
  for (const [placeholder, list] of Object.entries(lists)) {
    if (list) {
      const parts: string[] = `\n${result}\n`.split(`\n${list}\n`);
      if (parts.length !== 2) return undefined;
      result = clean(parts.join(`\n${placeholder}\n`));
      continue;
    }
    // Without a list, the only clue left is the line above the placeholder.
    const [, above, gap] = /([^\n]+)(\n+)$/.exec(template.slice(0, Math.max(0, template.indexOf(placeholder)))) ?? [];
    if (!above || !gap) return undefined;
    const parts: string[] = `\n${result}\n`.split(`\n${above.trimEnd()}\n`);
    if (parts.length !== 2) return undefined;
    const after = parts[1]!.replace(new RegExp(`^\\n{0,${gap.length - 1}}`), "");
    result = clean(`${parts[0]}\n${above.trimEnd()}${gap}${placeholder}${after}`);
  }
  return result;
}
