import { existsSync } from "node:fs";
import { Card, DEFAULTS, flat, LOGIC, LoreError, type Meta, sameValue, slug } from "./card.js";
import { isGenerated, render } from "./export.js";
import { idProblems } from "./ids.js";
import { showProblem } from "./lint.js";
import { type Universe, writeAtomic } from "./universe.js";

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
      errors.push(`${label}: missing or invalid id (import the JSON downloaded from JanitorAI)`);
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
function matchNew(data: Entry[], cards: Card[]) {
  const local = new Set(cards.map((c) => c.id).filter(Boolean));
  const online = new Set(data.map((e) => e.id));
  const todo = new Set(data.filter((e) => !local.has(e.id)));
  const free = new Set(cards.filter((c) => c.isEntry && !c.id));
  const lost = new Set(cards.filter((c) => c.isEntry && c.id && !online.has(c.id)));
  const sameText = (c: Card, e: Entry) => flat(render(c, cards)) === flat(contentOf(e));
  const sameName = (c: Card, e: Entry) => c.name.trim() === nameOf(e).trim();
  const linked = new Map<string, Card>(), moved = new Map<string, Card>(), unclear: string[] = [];
  for (const [pool, found] of [[free, linked], [lost, moved]] as const) {
    // from most to least certain: name and text, then name only, then text only
    for (const same of [(c: Card, e: Entry) => sameName(c, e) && sameText(c, e), sameName, sameText]) {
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

export interface ImportResult {
  /** If not empty, nothing was written. */
  errors: string[];
  /** True if acceptIds would let the import go through. */
  needsAcceptIds: boolean;
  updated: number;
  created: number;
  messages: string[];
}

/** Imports a JanitorAI export. Nothing is written if an id is wrong. */
export function importJson(universe: Universe, raw: unknown, acceptIds = false): ImportResult {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) raw = (raw as Meta).entries ?? raw;
  const items = raw && typeof raw === "object" ? Object.values(raw) : [];
  if (!items.length || items.some((e) => !e || typeof e !== "object")) {
    throw new LoreError("This JSON is not a JanitorAI lorebook export.");
  }
  const cards = universe.loadAll();
  const result: ImportResult = { errors: [], needsAcceptIds: false, updated: 0, created: 0, messages: [] };
  result.errors = importErrors(items, cards, universe);
  if (result.errors.length) return result;

  const data = items as Entry[];
  const { linked, moved, unclear } = matchNew(data, cards);
  if (unclear.length || (moved.size && !acceptIds)) {
    result.errors = [...[...moved].map(([id, c]) => `${c.rel}: id changed online, ${c.id} -> ${id}`), ...unclear];
    result.needsAcceptIds = moved.size > 0 && !unclear.length;
    return result;
  }

  const matched = new Map([...linked, ...moved]);
  const byId = new Map(cards.filter((c) => c.id).map((c) => [c.id!, c]));
  // Usual exports number the entries from their position; any other numbering is kept as it is.
  const regular = data.every((e) => typeof e.priority === "number" && e.insertion_order === e.priority * 100)
    && new Set(data.map((e) => e.priority)).size === data.length;
  for (const [i, e] of data.entries()) {
    const old = byId.get(e.id) ?? matched.get(e.id);
    const meta = metaOf(e, i + 1, regular);
    let body = contentOf(e).trim();
    if (old) {
      if (!sameValue(list(e.tags), old.folderTags)) meta.tags = list(e.tags);
      for (const k of ["summary", "rank"]) if (k in old.meta) meta[k] = old.meta[k];
      if (isGenerated(old) || matched.has(e.id)) { // do not overwrite the local text
        if (flat(body) !== flat(render(old, cards))) {
          const file = `_inbox/${slug(nameOf(e))}.conflict.txt`;
          writeAtomic(universe.file(file), body + "\n");
          result.messages.push(`! ${old.rel}: text changed online, merge it by hand -> world/${file}`);
        }
        body = old.body;
      }
      universe.save(new Card(old.rel, meta, body));
      result.updated++;
    } else {
      if (list(e.tags).length) meta.tags = e.tags;
      const base = `_inbox/${slug(nameOf(e))}`;
      let rel = `${base}.md`;
      for (let n = 2; existsSync(universe.file(rel)); n++) rel = `${base}-${n}.md`;
      universe.save(new Card(rel, meta, body));
      result.created++;
    }
  }
  universe.saveIds(universe.loadAll());
  for (const [id, c] of matched) result.messages.push(`id linked: ${c.rel} -> ${id}`);
  const online = new Set(data.map((e) => e.id)), reattached = new Set(matched.values());
  for (const c of cards) {
    if (c.isEntry && !(c.id && online.has(c.id)) && !reattached.has(c)) {
      result.messages.push(`! missing from the imported JSON (nothing is deleted): ${c.rel}`);
    }
  }
  return result;
}
