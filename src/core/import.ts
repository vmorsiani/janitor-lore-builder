import { existsSync } from "node:fs";
import { join } from "node:path";
import { Card, DEFAULTS, flat, LOGIC, LoreError, type Meta, sameValue, slug } from "./card.js";
import { addMissingLists, fileByTag, freePath, isStarter, type Moved, moveTree, sectionFor } from "./edit.js";
import { listsOf, ordered, parentsOf, render, toJson } from "./export.js";
import { idProblems } from "./ids.js";
import { showProblem } from "./lint.js";
import { sameTag } from "./sections.js";
import { clean, type Known, knownAs, recordImport, restoreLists, type Snapshot, snapshots } from "./sync.js";
import { listTrash, type Trashed } from "./trash.js";
import { ancestorsOf, INBOX, insideOf, isInside, WORLD_CARD } from "./tree.js";
import { hash, type Universe, writeAtomic } from "./universe.js";

type Entry = Meta & { id: string };

/** Export fields that build recomputes, not to be copied as is into the card. */
const DERIVED = new Set(["content", "key", "keysRaw", "keysecondary", "keysecondaryRaw", "selectiveLogic",
  "name", "id", "tags", "priority", "insertion_order"]);

const nameOf = (e: Meta) => String(e.name ?? "?");
const contentOf = (e: Meta) => String(e.content ?? "");
const list = (v: unknown) => (Array.isArray(v) ? v : []);

/** Checks the JSON and the ids before anything is written. */
function importErrors(data: Meta[], cards: Card[], universe: Universe): string[] {
  const errors: string[] = [], seen = new Map<string, string>(), local = new Map<string, string>();
  data.forEach((e, i) => {
    const label = `entry ${i + 1} "${nameOf(e)}"`;
    if (typeof e.name !== "string" || !e.name.trim()) errors.push(`${label}: missing name`);
    if (typeof e.id !== "string" || !e.id.trim()) {
      errors.push(`${label}: missing or invalid id (JanitorAI gives the ids: import the JSON from there)`);
    } else if (seen.has(e.id)) errors.push(`${label}: same id as ${seen.get(e.id)} (${e.id})`);
    else seen.set(e.id, label);
    if (e.selectiveLogic != null && !LOGIC[e.selectiveLogic as number]) {
      errors.push(`${label}: unknown selectiveLogic (${e.selectiveLogic})`);
    }
  });
  for (const c of cards) {
    if (!c.id) continue;
    if (local.has(c.id)) errors.push(`${c.rel}: same id as ${local.get(c.id)}`);
    else local.set(c.id, c.rel);
  }
  return [...errors, ...idProblems(cards, universe.knownIds()).changed.map(showProblem)];
}

/** Links unknown ids to cards: cards without an id, ids changed online, unclear cases. */
function matchNew(data: Entry[], cards: Card[], history: Snapshot[]) {
  const local = new Set(cards.map((c) => c.id).filter(Boolean));
  const online = new Set(data.map((e) => e.id));
  const todo = new Set(data.filter((e) => !local.has(e.id)));
  const free = new Set(cards.filter((c) => c.isEntry && !c.id));
  const lost = new Set(cards.filter((c) => c.isEntry && c.id && !online.has(c.id)));
  // The card may have changed since it was uploaded: its exported versions count too.
  const versions = new Map([...free, ...lost].map((c) =>
    [c, [toJson(c, 0, cards), ...history.flatMap((s) => { const k = knownAs(s, c); return k ? [k.entry] : []; })]]));
  const some = (c: Card, same: (version: Meta) => boolean) => versions.get(c)!.some(same);
  const sameText = (c: Card, e: Entry) => some(c, (v) => flat(contentOf(v)) === flat(contentOf(e)));
  const sameName = (c: Card, e: Entry) => some(c, (v) => nameOf(v).trim() === nameOf(e).trim());
  const sameKeys = (c: Card, e: Entry) => list(e.key).length > 0 && some(c, (v) => sameValue(v.key, e.key));
  const linked = new Map<string, Card>(), moved = new Map<string, Card>(), unclear: string[] = [];
  for (const [pool, found] of [[free, linked], [lost, moved]] as const) {
    // from most to least certain
    for (const same of [(c: Card, e: Entry) => sameName(c, e) && sameText(c, e), sameName, sameText, sameKeys]) {
      const pairs = [...todo].flatMap((e) => [...pool].filter((c) => same(c, e)).map((c) => [c, e] as const));
      for (const [c, e] of pairs) {
        if (pairs.filter((p) => p[0] === c).length === 1 && pairs.filter((p) => p[1] === e).length === 1) {
          found.set(e.id, c);
          pool.delete(c);
          todo.delete(e);
        }
      }
    }
    for (const e of todo) {
      const twins = [...pool].filter((c) => sameName(c, e) || sameText(c, e)).map((c) => c.rel);
      if (twins.length) {
        unclear.push(`"${nameOf(e)}" (${e.id}): several cards could match, `
          + `write the id by hand in the right card (${twins.join(", ")})`);
      }
    }
  }
  return { linked, moved, unclear };
}

/** The card header for a JanitorAI entry. */
function metaOf(e: Entry, position: number, regular: boolean): Meta {
  const meta: Meta = { name: e.name, id: e.id };
  meta.order = regular ? e.priority : position;
  if (!regular) for (const k of ["priority", "insertion_order"]) if (k in e) meta[k] = e[k];
  meta.keys = list(e.key);
  if (list(e.keysecondary).length) meta.secondary = e.keysecondary;
  if (e.selectiveLogic) meta.logic = LOGIC[e.selectiveLogic as number];
  if (typeof e.keysRaw === "string" && e.keysRaw !== list(e.key).join(", ")) meta.keysRaw = e.keysRaw;
  if (typeof e.keysecondaryRaw === "string" && e.keysecondaryRaw !== list(e.keysecondary).join(", ")) {
    meta.keysecondaryRaw = e.keysecondaryRaw;
  }
  const unknown: Meta = {};
  for (const [k, v] of Object.entries(e)) {
    if (DERIVED.has(k)) continue;
    // In their own group, unknown fields cannot be mistaken for a field of the card, such as "summary".
    if (!(k in DEFAULTS)) unknown[k] = v;
    else if (!sameValue(DEFAULTS[k], v)) meta[k] = v;
  }
  if (Object.keys(unknown).length) meta.janitor = unknown;
  return meta;
}

/** A field changed both in the card and on JanitorAI. */
export interface Conflict {
  /** Identifies the field and both values, so that an answer never applies to something else. */
  key: string;
  path: string;
  name: string;
  field: string;
  local: string;
  online: string;
  note?: string;
}
export type Side = "local" | "online";

export interface ImportOptions {
  acceptIds?: boolean;
  /** The side to keep for each conflict, by key, or for all of them. */
  keep?: Record<string, Side> | Side;
  /** Leaves out the entries whose card is in the trash can. */
  skipTrashed?: boolean;
}

export interface ImportResult {
  /** If not empty, nothing was written. */
  errors: string[];
  /** True if acceptIds would let the import go through. */
  needsAcceptIds: boolean;
  /** If not empty, nothing was written: `keep` must settle them. */
  conflicts: Conflict[];
  /** If not empty, nothing was written: restore these cards, or leave them out with `skipTrashed`. */
  trashed: Trashed[];
  updated: number;
  created: number;
  /** How many of the new cards are in the inbox, because they have no tag. */
  toSort: number;
  messages: string[];
}

const LABELS: Record<string, string> = {
  key: "keys", keysecondary: "secondary keys", selectiveLogic: "secondary keys rule", content: "text",
};
const labelOf = (field: string) => LABELS[field] ?? field;
const show = (field: string, v: unknown) => field === "enabled" ? (v ? "on" : "off") : field === "selectiveLogic" ? LOGIC[v as number]!
  : v === undefined ? "(none)" : Array.isArray(v) && v.every((x) => typeof x === "string") ? v.join(", ")
  : typeof v === "string" ? v : JSON.stringify(v);

/** The fields to compare one by one: not the text, the position, or what follows from another field. */
function comparable(e: Meta): Meta {
  const { id, content, keysRaw, keysecondaryRaw, priority, insertion_order, ...rest } = e;
  return {
    ...DEFAULTS, ...rest, tags: list(e.tags), key: list(e.key), keysecondary: list(e.keysecondary), selectiveLogic: e.selectiveLogic ?? 0,
  };
}

/** Writes an online value in the header of a card. */
function setField(meta: Meta, field: string, e: Entry, card: Card) {
  const v = comparable(e)[field];
  const set = (k: string, next: unknown, isDefault: boolean) => { if (isDefault) delete meta[k]; else meta[k] = next; };
  const raw = (k: string, words: unknown[]) => set(k, e[k], typeof e[k] !== "string" || e[k] === words.join(", "));
  if (field === "key") { meta.keys = v; raw("keysRaw", v as unknown[]); }
  else if (field === "keysecondary") { set("secondary", v, !(v as unknown[]).length); raw("keysecondaryRaw", v as unknown[]); }
  else if (field === "selectiveLogic") set("logic", LOGIC[v as number], !v);
  else if (field === "tags") set("tags", v, sameValue(v, card.folderTags));
  else if (field === "name") meta.name = v;
  else if (field in DEFAULTS) set(field, v, sameValue(v, DEFAULTS[field]));
  else {
    const { [field]: _, ...others } = (meta.janitor ?? {}) as Meta;
    const janitor = v === undefined ? others : { ...others, [field]: v };
    set("janitor", janitor, !Object.keys(janitor).length);
  }
}

/**
 * The snapshots that may be the version that was online before the user edited it there:
 * those that look the most like the imported JSON. Several can be as likely.
 */
function likelyBases(history: Snapshot[], pairs: [Entry, Card][]): Snapshot[] {
  const scores = history.map((s) => pairs.reduce((sum, [e, card]) => {
    const known = knownAs(s, card, e.id)?.entry;
    if (!known) return sum;
    const a = comparable(e), b = comparable(known);
    const same = Object.keys({ ...a, ...b }).filter((k) => sameValue(a[k], b[k])).length;
    return sum + same + Number(clean(e.content) === clean(known.content));
  }, 0));
  const best = Math.max(...scores);
  return history.filter((_, i) => scores[i] === best);
}

/**
 * Imports a JanitorAI export. In a card that already exists, only what changed online is updated.
 * Nothing is written if an id is wrong, or if a field changed on both sides and `keep` does not settle it.
 */
export function importJson(universe: Universe, raw: unknown, { acceptIds = false, keep = {}, skipTrashed = false }: ImportOptions = {}): ImportResult {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) raw = (raw as Meta).entries ?? raw;
  const items = raw && typeof raw === "object" ? Object.values(raw) : [];
  if (!items.length || items.some((e) => !e || typeof e !== "object")) {
    throw new LoreError("This JSON is not a JanitorAI lorebook export.");
  }
  const cards = universe.loadAll();
  const result: ImportResult = { errors: [], needsAcceptIds: false, conflicts: [], trashed: [], updated: 0, created: 0, toSort: 0, messages: [] };
  result.errors = importErrors(items, cards, universe);
  if (result.errors.length) return result;

  const data = items as Entry[], history = snapshots(universe);
  const { linked, moved, unclear } = matchNew(data, cards, history);
  if (unclear.length || (moved.size && !acceptIds)) {
    result.errors = [...[...moved].map(([id, c]) => `${c.rel}: id changed online, ${c.id} -> ${id}`), ...unclear];
    result.needsAcceptIds = moved.size > 0 && !unclear.length;
    return result;
  }

  const matched = new Map([...linked, ...moved]);
  const byId = new Map(cards.filter((c) => c.id).map((c) => [c.id!, c]));
  const cardOf = (e: Entry) => byId.get(e.id) ?? matched.get(e.id);
  const inTrash = new Map(listTrash(universe).filter((t) => t.id).reverse().map((t) => [t.id!, t])); // the latest one wins
  if (!skipTrashed) {
    result.trashed = data.flatMap((e) => { const t = !cardOf(e) && inTrash.get(e.id); return t ? [t] : []; });
    if (result.trashed.length) return result;
  }
  // Usual exports number the entries from their position; any other numbering is kept as it is.
  const regular = data.every((e) => typeof e.priority === "number" && e.insertion_order === e.priority * 100)
    && new Set(data.map((e) => e.priority)).size === data.length;
  const inOrder = regular ? data.toSorted((a, b) => (a.priority as number) - (b.priority as number)) : data;
  const pairs = inOrder.flatMap((e) => { const c = cardOf(e); return c ? [[e, c] as [Entry, Card]] : []; });
  const bases = likelyBases(history, pairs);
  const takeOrder = mergeOrder(pairs, cards, bases, regular, result.messages);

  const toSave: Card[] = [], published = new Set<string>(), discarded: Conflict[] = [], imported = new Map<Entry, Known>();
  const lastEnabled = (card: Card, e: Entry) => history.flatMap((s) => { const k = knownAs(s, card, e.id); return k ? [comparable(k.entry).enabled === true] : []; });

  /** Whether the difference only comes from a card that contains this one, so that its own switch must not change. */
  const isSettledByParent = (card: Card, e: Entry, online: boolean) => {
    const isOnOnline = (c: Card) => data.find((x) => cardOf(x) === c)?.enabled;
    const parents = parentsOf(card, cards), off = parents.filter((c) => !c.enabled);
    if (!online) return parents.some((c) => isOnOnline(c) === false);
    if (!off.length || !card.enabled) return false;
    const blocking = off.find((c) => !isOnOnline(c));
    if (blocking && lastEnabled(card, e).at(-1) === false) {
      result.messages.push(`! ${card.rel}: it is on on JanitorAI, but "${blocking.name}", which contains it, is off here, so it stays off`);
    }
    return true;
  };

  /**
   * Switching a card back online gives the JSON from before it was switched here. So the likely base proves nothing,
   * only what was last exported does: `keep` if the change was made here since. Otherwise a note, if there is a doubt.
   */
  const enabledBase = (card: Card, e: Entry, online: boolean): { keep?: boolean; note?: string } => {
    const values = lastEnabled(card, e);
    if (values.length && values.at(-1) === online) return { keep: true };
    if (card.isDraft) return { note: "This draft is on on JanitorAI. Yours: it stays a draft, exported as disabled. JanitorAI's: it is published, and goes to the inbox to be sorted." };
    if (!values.includes(online)) return {};
    return { note: `You turned it ${online ? "off" : "on"} here. Either it was turned ${online ? "on" : "off"} again on JanitorAI, or your last export was not pasted there: then keep yours.` };
  };

  for (const [i, e] of data.entries()) {
    const card = cardOf(e);
    if (!card) continue;
    const known = bases.map((s) => knownAs(s, card, e.id)).filter((k) => k !== undefined);
    const meta: Meta = { ...card.meta, id: e.id }, changed: string[] = [];
    let { body } = card;
    // The user wrote nothing in the card of a new world, so there is nothing to ask: JanitorAI's version is taken.
    // Except an empty text, which would take the entry out of the export: the card then keeps its text and its keys.
    const starter = !known.length && isStarter(card), text = clean(e.content);
    if (starter && !text) result.messages.push(`"${card.name}" has no text on JanitorAI: its card here keeps the text it was created with`);

    /** Whether to take the online value. With several likely bases, only when none of them makes it a loss. */
    const takeOnline = (field: string, isBaseOf: (side: Side, k: Known) => boolean, local: unknown, online: unknown, note?: string) => {
      if (starter) {
        if (!text && (field === "content" || (field === "key" && !(online as unknown[]).length))) return false;
        changed.push(labelOf(field));
        return true;
      }
      if (known.some((k) => isBaseOf("online", k))) return false;
      if (known.length && !note && known.every((k) => isBaseOf("local", k))) { changed.push(labelOf(field)); return true; }
      const conflict: Conflict = {
        key: hash(JSON.stringify([e.id, field, local, online ?? null])), path: card.rel, name: card.name,
        field: labelOf(field), local: show(field, local), online: show(field, online), ...(note && { note }),
      };
      const side = typeof keep === "string" ? keep : keep[conflict.key];
      if (!side) { result.conflicts.push(conflict); return false; }
      if (field === "content") discarded.push(side === "local" ? conflict : { ...conflict, online: conflict.local });
      if (side === "online") changed.push(labelOf(field));
      return side === "online";
    };

    const mine = comparable(toJson(card, 0, cards)), theirs = comparable(e);
    for (const field of Object.keys({ ...mine, ...theirs })) {
      if (sameValue(mine[field], theirs[field])) continue;
      const sides = { local: mine, online: theirs };
      if (field === "enabled" && isSettledByParent(card, e, theirs.enabled === true)) continue;
      const state = field === "enabled" ? enabledBase(card, e, theirs.enabled === true) : undefined;
      if (state?.keep) continue;
      const isBaseOf = (side: Side, k: Known) => state ? side === "local" : sameValue(comparable(k.entry)[field], sides[side][field]);
      const turnedOn = card.isDraft && field === "enabled", note = state?.note;
      if (!takeOnline(field, isBaseOf, mine[field], theirs[field], note)) continue;
      setField(meta, field, e, card);
      if (turnedOn) published.add(card.rel);
    }

    const last = known.at(-1);
    const lists = starter && text ? {} : last?.lists ?? (last?.path ? {} : listsOf(card, cards)); // an older export has no path and tells nothing about lists
    if (text !== clean(render(card, cards))) {
      const hasLists = Object.keys(lists).length > 0;
      const restored = hasLists ? restoreLists(text, lists, card.text) : text;
      const isBaseOf = (side: Side, k: Known) => side === "online" ? clean(k.entry.content) === text
        : card.text === (hasLists ? restoreLists(clean(k.entry.content), k.lists ?? lists, card.text) : clean(k.entry.content));
      const note = restored === undefined
        ? "Its automatic list was edited on JanitorAI. The list comes from the short descriptions of the cards: keep yours and edit them there. Otherwise this list stays as it is in the text."
        : undefined;
      if (restored !== card.text && takeOnline("content", isBaseOf, body, restored ?? text, note)) body = restored ?? text;
    }

    if (takeOrder || starter) {
      meta.order = regular ? e.priority : i + 1;
      for (const k of ["priority", "insertion_order"]) if (regular || !(k in e)) delete meta[k]; else meta[k] = e[k];
    }
    imported.set(e, { entry: e, path: card.rel, ...(Object.keys(lists).length > 0 && { lists }) });
    if (changed.length && !starter) result.messages.push(`${card.rel}: updated from JanitorAI (${changed.join(", ")})`);
    if (body !== card.body || !sameValue(meta, card.meta) || published.has(card.rel)) toSave.push(new Card(card.rel, meta, body));
  }
  if (result.conflicts.length) return { ...result, messages: [] };

  const wasHere = new Set(history.flat().map((k) => k.entry.id).filter(Boolean));
  for (const card of toSave) universe.save(card);
  /** Cards that moved are recorded where they are now. */
  const follow = (moved: Moved) => {
    for (const [e, known] of imported) if (known.path && moved[known.path]) imported.set(e, { ...known, path: moved[known.path] });
  };
  for (const draft of published) {
    if (ancestorsOf(draft).some((p) => published.has(p))) continue; // it comes with the card that contains it
    // What is inside a published draft and still off on JanitorAI must not come on with it.
    for (const c of universe.loadAll()) {
      if (isInside(c.rel, draft) && c.isEntry && !published.has(c.rel)) universe.save(new Card(c.rel, { ...c.meta, enabled: false }, c.body));
    }
    const target = freePath(universe, `${INBOX}/${insideOf(draft.split("/").at(-1)!)}`);
    follow(moveTree(universe, draft, target));
    result.messages.push(`${draft}: published on JanitorAI, it is now ${target}`);
  }
  result.updated = toSave.length;
  // A card follows its main tag when it changed online, or when it was still waiting in the inbox.
  const saved = new Map(toSave.map((c) => [c.rel, c]));
  for (const [, before] of pairs) {
    const card = saved.get(before.rel) ?? before;
    if (published.has(card.rel) || (before.dir !== INBOX && sameValue(before.tags, card.tags))) continue;
    const moved = fileByTag(universe, card), rel = moved[card.rel];
    if (!rel) continue;
    follow(moved);
    result.messages.push(`${card.rel}: moved to ${rel}, for its tag`);
  }
  for (const [i, e] of data.entries()) {
    if (cardOf(e)) continue;
    if (inTrash.has(e.id)) {
      // What changed online was not taken: keep the version from before, to see the change if the card is restored.
      const before = (bases.at(-1) ?? []).find((k) => k.entry.id === e.id);
      if (before) imported.set(e, before);
      continue;
    }
    const meta = metaOf(e, i + 1, regular);
    const tags = list(e.tags).map(String), dir = sectionFor(tags);
    // The world's own card is the only one with a fixed place. Other entries about the world have a section.
    const rel = dir === "world" && sameTag(nameOf(e), universe.name) && !existsSync(universe.file(WORLD_CARD)) ? WORLD_CARD
      : freePath(universe, `${dir}/${slug(nameOf(e))}`);
    if (tags.length && !sameValue(tags, new Card(rel, {}, "").folderTags)) meta.tags = e.tags;
    if (dir === INBOX) result.toSort++;
    universe.save(new Card(rel, meta, contentOf(e)));
    imported.set(e, { entry: e, path: rel });
    result.created++;
    if (wasHere.has(e.id)) result.messages.push(`! "${nameOf(e)}" was deleted here but is still on JanitorAI: it is back, in ${rel}`);
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  for (const c of discarded) {
    const file = join(".trash", stamp, c.path.replace(/\.md$/, ".txt"));
    writeAtomic(join(universe.root, file), c.online + "\n");
    result.messages.push(`${c.path}: the text you did not keep is in ${file}`);
  }
  addMissingLists(universe);
  universe.saveIds(universe.loadAll());
  recordImport(universe, inOrder.flatMap((e) => imported.get(e) ?? []));
  if (matched.size) result.messages.push(`${matched.size} card(s) linked to their id on JanitorAI`);
  const online = new Set(data.map((e) => e.id)), reattached = new Set(matched.values());
  for (const c of cards) {
    if (c.isEntry && !(c.id && online.has(c.id)) && !reattached.has(c) && (history.length || !isStarter(c))) {
      result.messages.push(`! missing from the imported JSON (nothing is deleted): ${c.rel}`);
    }
  }
  return result;
}

/** Whether to take the online order. When it changed on both sides, the local one is kept and the user is told. */
function mergeOrder(pairs: [Entry, Card][], cards: Card[], bases: Snapshot[], regular: boolean, messages: string[]): boolean {
  const base = bases.at(-1) ?? [];
  const position = new Map(ordered(cards).map((c, i) => [c, i]));
  const baseOf = ([e, c]: [Entry, Card]) => knownAs(base, c, e.id);
  const common = pairs.filter((p) => position.has(p[1]) && (!base.length || baseOf(p)));
  const ids = (list: [Entry, Card][]) => list.map(([e]) => e.id).join("\n");
  const online = ids(common), local = ids(common.toSorted((a, b) => position.get(a[1])! - position.get(b[1])!));
  const before = ids(common.toSorted((a, b) => base.indexOf(baseOf(a)!) - base.indexOf(baseOf(b)!)));
  const renumbered = !regular && common.some((p) =>
    ["priority", "insertion_order"].some((k) => !sameValue(baseOf(p)?.entry[k], p[0][k])));
  if (!common.length || (online === (base.length ? before : local) && !renumbered)) return false;
  if (base.length && local !== before && local !== online) {
    messages.push("! the order changed both here and on JanitorAI: yours is kept");
    return false;
  }
  messages.push("order of the entries updated from JanitorAI");
  return true;
}
