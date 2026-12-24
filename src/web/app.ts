import type { CardView, Home, Preview, State } from "../api.js";
import type { Meta } from "../core/card.js";
import { diffWords, type Piece } from "../core/diff.js";
import type { NewCard, PlacesTo } from "../core/edit.js";
import type { BuildResult } from "../core/export.js";
import type { ImportOptions, ImportResult, Side } from "../core/import.js";
import { folderName } from "../core/names.js";
import { CHARACTERS, mainTag, sectionIn, SECTIONS } from "../core/sections.js";
import type { Trashed } from "../core/trash.js";
import type { FolderList, Opened, WorldInfo } from "../core/worlds.js";

/** Unsaved changes to a card, on top of the file version identified by `hash`. */
interface Draft { hash: string; fields: Meta; body?: string }

const LOGIC_LABELS: Record<string, string> = {
  and_any: "at least one is present",
  and_all: "all are present",
  not_any: "none is present",
  not_all: "not all are present",
};

/** Folder of the open world, from the address of the page. Empty on the start screen. */
const worldRoot = new URLSearchParams(location.search).get("world") ?? "";

let state: State = { name: "", root: "", maxTokens: 300, genericKeys: [], cards: [], invalid: [], folders: [], trash: [] };
let preview: Preview = { problems: [], hits: [], total: 0, entries: 0, tokens: 0 };
let openPath: string | undefined;
/** Whether the trash can is shown instead of a card. */
let trashOpen = false;
const drafts = new Map<string, Draft>();

// --- Helpers ---

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

type Child = Node | string | false | undefined;

/** Creates an element. Text is always inserted as text, never as HTML. */
function h<K extends keyof HTMLElementTagNameMap>(
  tag: K, props: Partial<Omit<HTMLElementTagNameMap[K], "style">> = {}, ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = Object.assign(document.createElement(tag), props);
  el.append(...children.filter((c): c is Node | string => c !== false && c !== undefined));
  return el;
}

function trashIcon(): SVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg"), path = document.createElementNS(svg.namespaceURI, "path");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", "trash-icon");
  path.setAttribute("d", "M2 4h12M6 4V2h4v2M3.5 4l.7 10h7.6l.7-10M6.5 7v4.5M9.5 7v4.5");
  svg.append(path);
  return svg as SVGElement;
}

class ApiError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

async function api<T>(path: string, body?: unknown): Promise<T> {
  const headers = { "X-World": encodeURIComponent(worldRoot), "Content-Type": "application/json" };
  const res = await fetch(`/api/${path}`, body === undefined ? { headers } : { method: "POST", headers, body: JSON.stringify(body) });
  const data = await res.json();
  if (!res.ok) throw new ApiError(data.error, res.status);
  return data;
}

let toastTimer = 0;
function toast(message: string) {
  $("toast").textContent = message;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => { $("toast").textContent = ""; }, 6000);
}

/** Runs an action and shows its error, if any. */
async function attempt(action: () => Promise<void>) {
  try { await action(); }
  catch (e) { toast(e instanceof TypeError ? "Lore Builder does not answer. Is it still running?" : (e as Error).message); }
}

/** Closes the open dialog as if the user had cancelled it. */
let dismiss = () => {};

/** With one of these as its only button, a dialog has nothing to cancel. */
const JUST_CLOSE = ["Close", "Done", "OK"];

interface Choice<T> { label: string; value: T; className?: string }

/**
 * Shows the choices as buttons, the first one being also the answer to Enter. Undefined if the user cancels.
 * Resolves at once, without waiting for the dialog's close event, which can come late.
 */
function choose<T>(title: string, choices: Choice<T>[], ...content: Child[]): Promise<T | undefined> {
  dismiss();
  const dialog = $<HTMLDialogElement>("dialog"), [first, ...others] = choices as [Choice<T>, ...Choice<T>[]];
  return new Promise((done) => {
    const finish = (answer?: T) => { dismiss = () => {}; dialog.close(); done(answer); };
    dismiss = () => finish();
    dialog.oncancel = (e) => { e.preventDefault(); finish(); };
    dialog.replaceChildren(h("form", { onsubmit: (e: Event) => { e.preventDefault(); finish(first.value); } },
      h("h2", {}, title), ...content,
      h("div", { className: "actions" },
        h("button", { className: `${first.className ?? "primary"} push` }, first.label),
        ...others.map((c) => h("button", { type: "button", className: c.className ?? "", onclick: () => finish(c.value) }, c.label)),
        !JUST_CLOSE.includes(first.label) && h("button", { type: "button", onclick: () => finish() }, "Cancel"))));
    dialog.showModal();
  });
}

const ask = async (title: string, confirm: string, ...content: Child[]) =>
  await choose(title, [{ label: confirm, value: true }], ...content) === true;

/** Splits on commas, except inside a /regular expression/. */
const splitKeys = (text: string) =>
  [...text.matchAll(/\s*(\/(?:\\.|[^\\/])+\/[a-z]*(?=\s*(?:,|$))|[^,]+)/g)].map((m) => m[1]!.trim()).filter(Boolean);

const messageList = (items: string[]) => h("ul", {}, ...items.map((i) => h("li", {}, i)));

// --- Cards and drafts ---

const cardAt = (path?: string) => state.cards.find((c) => c.path === path);
const folderOf = (path: string) => path.split("/").slice(0, -1).join("/");
const WORLD = "_index.md";
/** The card of an area or of the world: it describes its folder and stays in it. */
const isIndex = (path: string) => path.split("/").at(-1) === "_index.md";
const areaOf = (path: string) => /^areas\/[^/]+(?=\/)/.exec(path)?.[0];
/** "areas" as a destination: the card becomes an area. */
const AREAS = "areas";
const isArea = (path: string) => isIndex(path) && areaOf(path) !== undefined;
/** Where a card is, as a destination that can be chosen. */
const placeOf = (path: string) => isArea(path) ? AREAS : folderOf(path);
/** The world stays where it is, and so does an area as long as it has places. */
const isMovable = (path: string) => !isIndex(path)
  || (isArea(path) && !state.cards.some((c) => c.path !== path && c.path.startsWith(`${folderOf(path)}/`)));
const DRAFTS = "_drafts";
const isDraft = (path: string) => path.startsWith(`${DRAFTS}/`);
const isPoi = (path: string) => folderOf(path).endsWith("/poi");

const value = (card: CardView, field: string) => {
  const fields = drafts.get(card.path)?.fields;
  return fields && field in fields ? fields[field] : card.meta[field];
};
const bodyOf = (card: CardView) => drafts.get(card.path)?.body ?? card.body;
const nameOf = (card: CardView) => String(value(card, "name") ?? card.name);

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

function draftOf(card: CardView): Draft {
  let draft = drafts.get(card.path);
  if (!draft) drafts.set(card.path, draft = { hash: card.hash, fields: {} });
  return draft;
}

function change(card: CardView, field: string, next: unknown) {
  const { fields } = draftOf(card);
  if (same(card.meta[field], next)) delete fields[field];
  else fields[field] = next ?? null;
  changed(card);
}

function changeBody(card: CardView, text: string) {
  const draft = draftOf(card);
  if (text === card.body) delete draft.body;
  else draft.body = text;
  changed(card);
}

/** The card as it is now: event handlers keep working after a refresh from disk. */
const current = (card: CardView) => cardAt(card.path) ?? card;

function changed(card: CardView) {
  const draft = drafts.get(card.path);
  if (draft && draft.hash === card.hash && draft.body === undefined && !Object.keys(draft.fields).length) drafts.delete(card.path);
  renderTree();
  renderActions();
  schedulePreview();
}

async function save(path = openPath) {
  const draft = path && drafts.get(path);
  if (!path || !draft) return;
  if (!cardAt(path)) return toast(`${path} no longer exists on disk`);
  const sent = JSON.stringify(draft);
  let saved: string;
  try {
    ({ path: saved } = await api<{ path: string }>("save", { path, hash: draft.hash, edit: { fields: draft.fields, body: draft.body } }));
  } catch (e) {
    if (e instanceof ApiError && e.status === 409) return refresh();
    throw e;
  }
  // Text typed while saving stays a draft, now on top of the saved version.
  const typedMeanwhile = JSON.stringify(draft) !== sent;
  if (!typedMeanwhile) drafts.delete(path);
  if (saved !== path) { // its main tag changed
    if (typedMeanwhile) { drafts.delete(path); drafts.set(saved, draft); }
    if (openPath === path) openPath = saved;
    await refresh();
    const now = cardAt(saved);
    if (typedMeanwhile && now) { draft.hash = now.hash; renderActions(); }
    return toast(`${now ? nameOf(now) : saved} moved to ${folderLabel(folderOf(saved))}, for its tag`);
  }
  await refresh(false); // the form already shows what was saved
  if (typedMeanwhile) {
    const card = cardAt(path);
    if (card) draft.hash = card.hash;
    renderActions();
  } else if (path === openPath && draft.body !== undefined && cardAt(path)?.body !== draft.body.trim()) {
    renderEditor(); // {{pois}} was added to the text
  }
}

async function move(path: string, dir: string) {
  const card = cardAt(path);
  if (!card || placeOf(path) === dir) return;
  const moved = await api<{ path: string }>("move", { path, hash: card.hash, dir });
  const draft = drafts.get(path);
  if (draft) { drafts.delete(path); drafts.set(moved.path, draft); }
  if (openPath === path) openPath = moved.path;
  reveal(moved.path);
  await refresh();
  const name = nameOf(cardAt(moved.path) ?? card);
  toast(dir === DRAFTS ? `${name} is now a draft: it is exported as disabled` : dir === AREAS ? `${name} is now an area` : `${name} moved to ${folderLabel(dir)}${
    areaOff(cardAt(moved.path) ?? card) ? ". This area is off, so the card is off too until you turn the area on" : ""}`);
}

/** The card's own switch. A draft is always off. */
const isEnabled = (card: CardView) => !isDraft(card.path) && card.meta.enabled !== false;
/** Whether a place is off because of its area, whatever its own switch. */
const areaOff = (card: CardView) => {
  const area = isPoi(card.path) ? cardAt(`${areaOf(card.path)}/_index.md`) : undefined;
  return area !== undefined && !isEnabled(area);
};
/** For the tree, where drafts have their own mark. */
const isOff = (card: CardView) => !isDraft(card.path) && (!isEnabled(card) || areaOff(card));
const placesOf = (card: CardView) => isArea(card.path)
  ? state.cards.filter((c) => c.path !== card.path && c.path.startsWith(`${folderOf(card.path)}/`)) : [];

/** Turns a card on or off at once. Unsaved changes stay unsaved. A draft that is turned on goes to the inbox. */
async function toggle(card: CardView) {
  if (isDraft(card.path)) {
    await move(card.path, "_inbox");
    return toast(`${nameOf(card)} is enabled. Moved to inbox`);
  }
  const { path, hash } = card, enabled = !isEnabled(card), draft = drafts.get(path);
  await api("save", { path, hash, edit: { fields: { enabled } } });
  await refresh(false);
  const now = cardAt(path);
  if (draft && now && draft.hash === hash) draft.hash = now.hash;
  if (openPath === path) renderEditor();
  renderTree();
  const places = placesOf(card).length;
  toast(places ? `${nameOf(card)} is ${enabled ? "on. Its places follow their own switch again" : `off, with its ${countOf(places, "place")}`}`
    : `${nameOf(card)} is ${enabled ? "on" : "off"}`);
}

function enabledSwitch(card: CardView): HTMLElement {
  const input = h("input", { type: "checkbox", checked: isEnabled(card) });
  input.setAttribute("role", "switch");
  input.onchange = () => void attempt(async () => {
    try { await toggle(current(card)); } finally { const now = cardAt(card.path); if (now) input.checked = isEnabled(now); }
  });
  return h("label", { className: `switch${areaOff(card) ? " overruled" : ""}`, title: isDraft(card.path) ? "Turn on: the draft goes to the inbox" : "Turn the entry on or off" }, "Enabled", input);
}

async function remove(card: CardView) {
  const inside = placesOf(card);
  const kept = "You can restore it from the trash can, at the bottom left.";
  const note = [card, ...inside].some((c) => c.meta.id)
    ? `${kept} JanitorAI knows these entries: you will be asked to confirm when copying the JSON.` : kept;
  let placesTo: PlacesTo | undefined;
  if (inside.length) {
    placesTo = await choose<PlacesTo>(`Remove ${nameOf(card)}: what about its places?`, [
      { label: "Move them to the inbox", value: "inbox" }, { label: "Remove them too", value: "trash", className: "remove" },
    ], h("p", {}, `This area has ${countOf(inside.length, "place")}:`), messageList(inside.map(nameOf)), h("p", {}, note));
    if (!placesTo) return;
  } else if (!await choose(`Remove ${nameOf(card)}?`, [{ label: "Remove", value: true, className: "remove" }], h("p", {}, note))) return;
  const { moved } = await api<{ moved: Record<string, string> }>("remove", { path: card.path, hash: current(card).hash, placesTo });
  for (const { path } of [card, ...inside]) {
    const draft = drafts.get(path), to = moved[path];
    drafts.delete(path);
    if (draft && to) drafts.set(to, draft);
    if (openPath === path) openPath = to;
  }
  await refresh();
}

function select(path: string) {
  openPath = path;
  trashOpen = false;
  reveal(path);
  renderTree();
  renderEditor();
  schedulePreview();
}

// --- Loading ---

let refreshes = 0;
/** Reads the cards again. The open form is only rebuilt when its card changed, to keep the cursor in place. */
async function refresh(rebuild = true) {
  const turn = ++refreshes;
  const next = await api<State>("state");
  if (turn !== refreshes) return;
  const before = cardAt(openPath);
  state = next;
  const after = cardAt(openPath);
  $("world-name").textContent = state.name;
  $("world").title = state.root;
  document.title = `${state.name} · Lore Builder`;
  renderTree();
  const openChanged = !after || before?.hash !== after?.hash || before?.path !== after?.path || formPath !== openPath;
  if (openChanged && rebuild && !(openPath && drafts.has(openPath) && formPath === openPath)) renderEditor();
  else renderActions();
  schedulePreview();
}

let previewTimer = 0, previews = 0;
function schedulePreview() {
  clearTimeout(previewTimer);
  previewTimer = window.setTimeout(() => void attempt(async () => {
    const turn = ++previews;
    const draft = openPath ? drafts.get(openPath) : undefined;
    const result = await api<Preview>("preview", {
      text: $<HTMLTextAreaElement>("sim-text").value, path: openPath,
      edit: draft && { fields: draft.fields, body: draft.body },
    });
    if (turn !== previews) return;
    preview = result;
    renderTree();
    renderPanel();
    renderCount();
  }), 150);
}

// --- Tree ---

const areaName = (area: string) => {
  const index = cardAt(`${area}/_index.md`);
  return index ? nameOf(index) : area.split("/").at(-1)!;
};

/** The world as the tree shows it: its card's name, or else the one in its settings. */
const worldLabel = () => {
  const card = cardAt(WORLD);
  return (card && nameOf(card).trim()) || state.name;
};

function folderLabel(dir: string): string {
  const area = dir.endsWith("/poi") && areaOf(dir);
  return area ? areaName(area) : { [AREAS]: "Locations, as an area", _inbox: "Inbox, to be sorted", [DRAFTS]: "Drafts" }[dir]
    ?? (isSection(dir) ? sectionLabel(dir) : dir || "world");
}

/** A type of card: a folder at the top of the world. */
const isSection = (dir: string) => /^[^_/][^/]*$/.test(dir);

/** The name of a section, or for a tag that this tool does not know, that tag. */
function sectionLabel(dir: string): string {
  const known = sectionIn(dir);
  if (known) return known.label;
  const tags = (state.cards.find((c) => folderOf(c.path) === dir)?.meta.tags ?? []) as string[];
  const label = String(tags[mainTag(tags)] ?? dir);
  return label.charAt(0).toUpperCase() + label.slice(1);
}

/** Asks for a type of card and adds its section. */
async function addSection() {
  const missing = SECTIONS.filter((s) => s.dir !== CHARACTERS && s.dir !== AREAS && !state.folders.includes(s.dir));
  let chosen: string | undefined;
  await ask("Add a section", "Close",
    h("p", {}, missing.length ? "Each section is a type of card, with the tag of the same name on JanitorAI." : "All the sections are already there."),
    h("div", { className: "types" }, ...missing.map((s) =>
      h("button", { type: "button", onclick: () => { chosen = s.dir; dismiss(); } }, `${s.icon} ${s.label}`))));
  if (!chosen) return;
  await api("section/add", { dir: chosen });
  await refresh();
}

async function removeSection(dir: string) {
  await api("section/remove", { dir });
  await refresh();
}

let dragged: string | undefined;
const TREE_ITEMS = "#tree button, #tree .card";

/** Folders closed in the tree, remembered by the browser for each world. */
const closed = {
  key: () => `closed:${state.root}`,
  read(): string[] { return JSON.parse(localStorage.getItem(this.key()) ?? "[]"); },
  set(folder: string, isClosed: boolean) {
    const others = this.read().filter((f) => f !== folder);
    localStorage.setItem(this.key(), JSON.stringify(isClosed ? [...others, folder] : others));
  },
};

/** Makes a card visible in the tree. */
function reveal(path: string) {
  if (isPoi(path) && areaOf(path)) closed.set(areaOf(path)!, false);
}

function cardButton(card: CardView): HTMLElement {
  const own = preview.problems.filter((p) => p.path === card.path);
  const level = own.some((p) => p.level === "error") ? "error" : own.length ? "warning" : undefined;
  // Not a <button>: Firefox does not let users drag buttons.
  const button = h("div", {
    className: `card${isOff(card) ? " off" : ""}`,
    title: card.path, draggable: isMovable(card.path), tabIndex: 0,
    onclick: () => select(card.path),
    onkeydown: (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); select(card.path); } },
    ondragstart: (e) => { dragged = card.path; e.dataTransfer!.effectAllowed = "move"; e.dataTransfer!.setData("text/plain", card.path); setTimeout(showTargets); },
    ondragend: () => { dragged = undefined; renderTree(); },
  },
    h("span", { className: "label" }, card.path === WORLD ? worldLabel() : nameOf(card)),
    drafts.has(card.path) && h("span", { className: "mark" }, "unsaved"),
    isDraft(card.path) && h("span", { className: "mark", title: "Exported as disabled" }, "draft"),
    isOff(card) && h("span", { className: "mark", title: areaOff(card) ? `Off because ${areaName(areaOf(card.path)!)} is off` : "Disabled" }, areaOff(card) ? "area off" : "off"),
    isPoi(card.path) && !bodyOf(card).trim() && h("span", { className: "mark", title: "Only a line in the area's list" }, "list only"),
    level && h("span", { className: `mark ${level}`, title: own.map((p) => p.message).join("\n") }, level === "error" ? "error" : String(own.length)));
  button.setAttribute("role", "button");
  button.setAttribute("aria-current", String(card.path === openPath));
  return button;
}

/** Stands for the card of the world or of an area that has none yet. Clicking it creates the card. */
const missingButton = (label: string, create: () => Promise<void>) =>
  h("button", { className: "card", title: `Describe ${label}`, onclick: () => void attempt(create) },
    h("span", { className: "label" }, label), h("span", { className: "mark" }, "no card yet"));

const addButton = (label: string, create: () => Promise<void>) =>
  h("button", { className: "icon", title: label, ariaLabel: label, onclick: () => void attempt(create) }, "+");

function toggleButton(folder: string, label: string, isOpen: boolean): HTMLElement {
  const text = `${isOpen ? "Close" : "Open"} ${label}`;
  const button = h("button", {
    className: "icon", title: text, ariaLabel: text, onclick: () => { closed.set(folder, isOpen); renderTree(); },
  }, isOpen ? "▾" : "▸");
  button.dataset.key = `toggle ${folder}`;
  return button;
}

/** Whether the dragged card can go to `dir`: not where it already is, nor inside itself. */
const canDrop = (dir: string) => dragged !== undefined && placeOf(dragged) !== dir && !(isArea(dragged) && dir.startsWith(`${folderOf(dragged)}/`));

/** Outlines the places where the dragged card can be dropped. */
function showTargets() {
  if (!dragged) return;
  $("tree").classList.add("dragging");
  for (const el of document.querySelectorAll<HTMLElement>("#tree [data-dir]")) el.classList.toggle("target", canDrop(el.dataset.dir!));
}

/** Lets cards be dropped on `el` to move them to `dir`. */
function dropTarget(el: HTMLElement, dir: string): HTMLElement {
  if (!dir) return el;
  el.dataset.dir = dir;
  el.ondragover = (e) => {
    if (!canDrop(dir)) return;
    e.preventDefault();
    el.classList.add("drop");
  };
  el.ondragleave = (e) => { if (!el.contains(e.relatedTarget as Node | null)) el.classList.remove("drop"); };
  el.ondrop = (e) => {
    e.preventDefault();
    const path = dragged;
    dragged = undefined;
    renderTree();
    if (path) void attempt(() => move(path, dir));
  };
  return el;
}

function renderTree() {
  if (dragged) return; // rebuilding the tree would cancel the drag
  $("tree").classList.remove("dragging");
  const query = $<HTMLInputElement>("filter").value.trim().toLowerCase();
  const visible = (c: CardView) => !query
    || [nameOf(c), c.path, ...((value(c, "keys") as unknown[] | null) ?? [])].some((s) => String(s).toLowerCase().includes(query));
  const position = (c: CardView | undefined, field: string) => Number((c && value(c, field)) ?? Infinity);
  const compare = (a: number, b: number) => (a === b ? 0 : a - b);
  const cardsIn = (dir: string) => {
    const field = dir.endsWith("/poi") ? "rank" : "order";
    return state.cards.filter((c) => folderOf(c.path) === dir && !isIndex(c.path) && visible(c))
      .sort((a, b) => compare(position(a, field), position(b, field)) || nameOf(a).localeCompare(nameOf(b)));
  };
  const closedFolders = closed.read();
  const isOpen = (folder: string) => Boolean(query) || !closedFolders.includes(folder);

  const group = (dir: string) => {
    const cards = cardsIn(dir), label = folderLabel(dir);
    if (query && !cards.length) return [];
    const icon = isSection(dir) ? sectionIn(dir)?.icon ?? "🏷️" : undefined;
    const isRemovable = isSection(dir) && dir !== CHARACTERS && ![...state.cards, ...state.invalid].some((c) => c.path.startsWith(`${dir}/`));
    return [dropTarget(h("div", { className: "group" },
      h("div", { className: "row-line" }, h("h3", {}, icon ? `${icon} ${label}` : label),
        isRemovable && h("button", { className: "icon", title: `Remove the empty section ${label}`, ariaLabel: `Remove the empty section ${label}`, onclick: () => void attempt(() => removeSection(dir)) }, "×"),
        dir !== "" && dir !== "_inbox" && addButton(newCardTitle(dir), () => createNew("card", dir))),
      dir === "_inbox" && h("p", { className: "hint" },
        "Drag each card to Locations to make it an area, to an area to make it one of its places, or to another section. Or open it and change its Folder."),
      dir === DRAFTS && cards.length > 0 && h("p", { className: "hint" }, `Exported as disabled: they never trigger. To publish one, drag it to a section or to an area.`),
      h("div", { className: "children" }, ...cards.map(cardButton),
        !cards.length && h("div", { className: "empty" }, dir === DRAFTS ? "Drag a card here to work on it" : "No card yet"))), dir)];
  };

  const area = (folder: string) => {
    const index = cardAt(`${folder}/_index.md`), label = areaName(folder), cards = cardsIn(`${folder}/poi`), open = isOpen(folder);
    if (query && !cards.length && !(index && visible(index))) return [];
    return [dropTarget(h("div", { className: "group" },
      h("div", { className: "row-line" },
        toggleButton(folder, label, open),
        index ? cardButton(index) : missingButton(label, () => createNew("area", folder)),
        !open && cards.length > 0 && h("span", { className: "mark" }, String(cards.length)),
        addButton(`New place in ${label}`, () => createNew("card", `${folder}/poi`))),
      open && cards.length > 0 && h("div", { className: "children" }, ...cards.map(cardButton))), `${folder}/poi`)];
  };

  const areaFolders = [...new Set([...state.folders, ...state.cards.map((c) => c.path)].map(areaOf).filter((a) => a !== undefined))]
    .sort((a, b) => compare(position(cardAt(`${a}/_index.md`), "rank"), position(cardAt(`${b}/_index.md`), "rank"))
      || areaName(a).localeCompare(areaName(b)));
  const world = cardAt(WORLD);
  const shownAreas = areaFolders.flatMap(area);
  const locations = query && !shownAreas.length ? [] : [h("div", { className: "group" },
    dropTarget(h("div", { className: "row-line" }, h("h3", {}, `${sectionIn(AREAS)!.icon} ${sectionIn(AREAS)!.label}`),
      addButton("New area", () => createNew("area"))), AREAS),
    h("div", { className: "children" }, ...shownAreas,
      !areaFolders.length && h("div", { className: "empty" }, "No area yet, add one with +"),
      dropTarget(h("div", { className: "new-area" }, "Drop here to make it an area"), AREAS)))];
  const rank = (dir: string) => { const i = SECTIONS.findIndex((s) => s.dir === dir); return i < 0 ? SECTIONS.length : i; };
  const sections = state.folders.filter((f) => isSection(f) && f !== CHARACTERS && f !== AREAS)
    .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  const worldGroup = h("div", { className: "group" },
    h("div", { className: "row-line heading" },
      world ? cardButton(world) : missingButton(worldLabel(), () => createNew("world")),
      addButton("Add a section", addSection)),
    h("div", { className: "children" }, ...group(CHARACTERS), ...locations, ...sections.flatMap(group)));

  const others = state.folders.filter((f) => f !== DRAFTS && !areaOf(f) && !isSection(f));
  if (state.cards.some((c) => folderOf(c.path) === "" && !isIndex(c.path))) others.push("");
  const keyOf = (el: Element | null | undefined) => el instanceof HTMLElement ? el.dataset.key ?? el.title : "";
  const focused = keyOf(document.activeElement?.closest(TREE_ITEMS));
  $("tree").replaceChildren(worldGroup, ...others.flatMap(group), ...group(DRAFTS),
    ...state.invalid.map((i) => h("div", { className: "group" },
      h("div", { className: "empty" }, h("span", { className: "mark error" }, "unreadable "), `${i.path}: ${i.message}`))));
  $("trash").replaceChildren(trashIcon(), h("span", { className: "label" }, "Trash can"),
    state.trash.length > 0 && h("span", { className: "mark" }, String(state.trash.length)) || "");
  $("trash").setAttribute("aria-current", String(trashOpen));
  if (focused) [...document.querySelectorAll<HTMLElement>(TREE_ITEMS)].find((b) => keyOf(b) === focused)?.focus();
}

// --- Editor ---

let formPath: string | undefined;
let actions = h("div"), banner = h("div"), count = h("span"), rendered = h("pre");

function field(label: string, control: HTMLElement, className = ""): HTMLElement {
  return h("label", { className: `field ${className}` }, h("span", {}, label), control);
}

function textInput(card: CardView, name: string, placeholder = ""): HTMLInputElement {
  const input = h("input", { value: String(value(card, name) ?? ""), placeholder });
  input.oninput = () => change(current(card), name, input.value || null);
  return input;
}

function numberInput(card: CardView, name: string, placeholder: string): HTMLInputElement {
  const input = h("input", { type: "number", value: String(value(card, name) ?? ""), placeholder });
  input.oninput = () => { if (!input.validity.badInput) change(current(card), name, input.value === "" ? null : input.valueAsNumber); };
  return input;
}

function checkbox(card: CardView, name: string, label: string, fallback: boolean): HTMLElement {
  const input = h("input", { type: "checkbox", checked: Boolean(value(card, name) ?? fallback) });
  input.onchange = () => change(current(card), name, input.checked === fallback ? null : input.checked);
  return h("label", { className: "checkbox" }, input, label);
}

/** A list of words shown as removable tags. Enter, comma or leaving the field adds the typed word. */
function tagInput(card: CardView, name: string, label: string, inherited?: string[]): HTMLElement {
  const input = h("input", { placeholder: "Add…", ariaLabel: `Add to ${label}` });
  const box = h("div", { className: "tags", onclick: (e) => { if (e.target === box) input.focus(); } });
  const words = () => ((value(current(card), name) as unknown[] | null) ?? inherited ?? []).map(String);
  const update = (next: string[]) => {
    change(current(card), name, inherited ? (same(next, inherited) ? null : next) : next.length || name === "keys" ? next : null);
    draw();
  };
  const draw = () => {
    const hadFocus = document.activeElement === input;
    box.replaceChildren(...words().map((w, i) => h("span", { className: "tag" }, w,
      h("button", { type: "button", ariaLabel: `Remove ${w}`, onclick: () => { update(words().filter((_, j) => j !== i)); input.focus(); } }, "×"))), input);
    if (hadFocus) input.focus();
  };
  const commit = () => {
    const typed = splitKeys(input.value);
    input.value = "";
    const next = [...new Set([...words(), ...typed])];
    if (typed.length && !same(next, words())) update(next);
  };
  input.onkeydown = (e) => {
    if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); commit(); }
    else if (e.key === "Backspace" && !input.value && words().length) update(words().slice(0, -1));
  };
  // In a regular expression, a comma may be part of it: wait for Enter.
  input.oninput = () => { if (input.value.includes(",") && !input.value.trimStart().startsWith("/")) commit(); };
  input.onblur = () => { if (input.value.trim()) setTimeout(commit); };
  draw();
  return h("div", { className: "field" }, h("span", {}, label), box);
}

const EDITED_HERE = new Set(["name", "id", "order", "rank", "keys", "secondary", "logic", "tags", "summary", "keysRaw", "keysecondaryRaw",
  "enabled", "constant", "matchWholeWords", "case_sensitive", "probability", "minMessages"]);

/** Shows the JanitorAI fields that the form does not edit, such as scripts, so that users know they are safe. */
function keptFields(card: CardView): HTMLElement | false {
  const { janitor, ...own } = card.meta;
  const kept = [...Object.entries(own).filter(([k]) => !EDITED_HERE.has(k)), ...Object.entries((janitor ?? {}) as Meta)];
  return kept.length > 0 && h("div", { className: "field kept" }, h("span", {}, "Kept from JanitorAI and exported unchanged"),
    ...kept.map(([k, v]) => h("pre", {}, `${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`)));
}

function renderEditor() {
  const card = cardAt(openPath);
  formPath = openPath;
  if (!card) {
    actions = h("div");
    banner = h("div");
    if (trashOpen) return renderTrash();
    $("editor").replaceChildren(banner, h("p", { className: "empty" },
      state.cards.length ? "Pick a card on the left." : "No card yet. Create one with a + on the left, or bring your lorebook from JanitorAI with Import JSON."));
    renderActions();
    return;
  }
  const poi = isPoi(card.path), world = card.path === WORLD, area = isIndex(card.path) && !world;
  const textLabel = poi ? "Text sent to the model (empty: only a line in the area's list)"
    : world ? "Text sent to the model ({{areas}} becomes the list of areas)"
    : area ? "Text sent to the model ({{pois}} becomes the list of its places)" : "Text sent to the model";
  const body = h("textarea", { className: "body", value: bodyOf(card) });
  body.oninput = () => changeBody(current(card), body.value);
  const logic = h("select", { value: "" }, ...Object.entries(LOGIC_LABELS).map(([v, label]) => h("option", { value: v }, label)));
  logic.value = String(value(card, "logic") ?? "and_any");
  logic.onchange = () => change(current(card), "logic", logic.value === "and_any" ? null : logic.value);
  const folder = h("select", {},
    ...[...new Set([placeOf(card.path), CHARACTERS, AREAS, ...state.folders])].filter((f) => !area || areaOf(f) !== areaOf(card.path)).map((f) => h("option", { value: f }, folderLabel(f))));
  folder.value = placeOf(card.path);
  folder.disabled = !isMovable(card.path);
  if (folder.disabled) folder.title = "This area has places: move them elsewhere first";
  folder.onchange = () => void attempt(async () => {
    try { await move(card.path, folder.value); } finally { folder.value = placeOf(openPath ?? card.path); }
  });

  banner = h("div");
  actions = h("div", { className: "actions" });
  count = h("span", { className: "count" });
  rendered = h("pre");
  $("editor").replaceChildren(h("div", { className: "form" },
    banner,
    h("div", { className: "card-tools" }, enabledSwitch(card),
      h("button", { className: "remove", title: "Remove", ariaLabel: "Remove", onclick: () => void attempt(() => remove(card)) }, trashIcon())),
    isDraft(card.path) && h("p", { className: "hint" }, "Draft: exported as disabled, so it never triggers. Turn it on or change its folder to publish it."),
    areaOff(card) && h("p", { className: "hint" }, `Off because its area, ${areaName(areaOf(card.path)!)}, is off. ${isEnabled(card)
      ? "It comes back on with the area." : "It is also disabled itself, so it stays off when the area comes back on."}`),
    h("div", { className: "title" }, field("Name", textInput(card, "name", card.name))),
    h("div", { className: "row" },
      !world && field("Folder", folder, "wide"),
      field("Position in the lorebook", numberInput(card, "order", "last"))),
    (poi || area) && h("div", { className: "row" },
      field(poi ? "Short description in the area's list" : "Short description in the world's list",
        textInput(card, "summary", "Without it, only the name is listed"), "wide"),
      field("Rank in the list", numberInput(card, "rank", "last"))),
    tagInput(card, "keys", "Keys that trigger the entry"),
    tagInput(card, "secondary", "Secondary keys"),
    field("With secondary keys, trigger only if", logic),
    h("label", { className: "field" },
      h("span", {}, textLabel, count), body),
    actions,
    h("details", { open: detailsOpen, ontoggle: (e) => { detailsOpen = (e.target as HTMLDetailsElement).open; } },
      h("summary", {}, "Advanced"),
      h("div", { className: "row" },
        checkbox(card, "constant", "Always active", false),
        checkbox(card, "matchWholeWords", "Match whole words", true), checkbox(card, "case_sensitive", "Case sensitive", false)),
      h("div", { className: "row" },
        field("Probability (%)", numberInput(card, "probability", "100")),
        field("Minimum messages", numberInput(card, "minMessages", "0"))),
      h("div", { className: "row" }, tagInput(card, "tags", "Tags", card.folderTags)),
      keptFields(card)),
    h("details", { open: isIndex(card.path) }, h("summary", {}, "Text as the model gets it"), rendered),
    h("div", { className: "path" }, `world/${card.path}`, h("br"), `id: ${card.meta.id ?? "none yet, JanitorAI assigns it on upload"}`)));
  renderActions();
  renderCount();
}
let detailsOpen = false;

// --- Trash can ---

function showTrash() {
  openPath = undefined;
  trashOpen = true;
  renderTree();
  renderEditor();
  schedulePreview();
}

function renderTrash() {
  const origin = ({ path, kind }: Trashed) => {
    if (kind === "text") return "a version of its text that you did not keep during an import";
    return path === WORLD ? "world" : isArea(path) ? "area" : isPoi(path) ? `place of ${areaName(areaOf(path)!)}`
      : isDraft(path) ? "draft" : isSection(folderOf(path)) ? `in ${sectionLabel(folderOf(path))}` : "card";
  };
  const date = (time: number) => new Date(time).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  $("editor").replaceChildren(h("div", { className: "form" },
    h("div", { className: "trash-head" }, h("h2", {}, "Trash can"),
      h("button", { className: "remove", disabled: !state.trash.length, onclick: () => void attempt(empty) }, "Empty trash can")),
    h("p", { className: "hint" }, "Cards in the trash can are never exported."),
    h("div", {}, ...state.trash.map((t) => h("div", { className: "trashed" },
      h("div", {}, t.name, h("small", {}, `${origin(t)}, removed ${date(t.removedAt)}`)),
      t.kind === "card" && h("button", { ariaLabel: `Restore ${t.name}`, onclick: () => void attempt(() => restore(t)) }, "Restore"))),
      !state.trash.length && h("p", { className: "empty" }, "The trash can is empty."))));
}

async function restore(item: Trashed) {
  const { path } = await api<{ path: string }>("restore", { file: item.file });
  reveal(path);
  await refresh();
  toast(path === item.path ? `${item.name} is back where it was`
    : isDraft(path) ? `${item.name} is back in Drafts, as ${path.split("/").at(-1)}`
    : `${item.name} is in the inbox: ${isPoi(item.path) ? "its area is gone" : "its place is taken"}`);
}

async function empty() {
  if (!await choose("Empty the trash can?", [{ label: "Delete for good", value: true, className: "remove" }],
    h("p", {}, `${countOf(state.trash.length, "item")} will be deleted from your computer. This cannot be undone.`))) return;
  await api("empty-trash", {});
  await refresh();
}

/** Save buttons, and the warning shown when the file changed under a draft. */
function renderActions() {
  const card = cardAt(openPath), draft = openPath ? drafts.get(openPath) : undefined;
  const conflict = draft && (!card || card.hash !== draft.hash);
  banner.className = conflict ? "banner" : "";
  const discard = () => { drafts.delete(openPath!); renderTree(); renderEditor(); schedulePreview(); };
  banner.replaceChildren(...(!conflict ? [] : card ? [
    h("p", {}, "This card changed on disk while you were editing it."),
    h("button", { onclick: discard }, "Load the disk version"),
    h("button", { onclick: () => { draft.hash = card.hash; renderEditor(); } }, "Keep my changes"),
  ] : [
    h("p", {}, "This card was moved or deleted on disk. Your unsaved text:"),
    h("button", { onclick: discard }, "Discard it"),
    h("pre", {}, draft.body ?? JSON.stringify(draft.fields, null, 2)),
  ]));
  if (!card) return;
  actions.replaceChildren(
    h("button", { className: "primary", disabled: !draft || Boolean(conflict), title: "Ctrl+S", onclick: () => void attempt(() => save()) }, "Save"),
    h("button", { disabled: !draft, onclick: discard }, "Revert"));
}

function renderCount() {
  if (!preview.open) return;
  count.textContent = `~${preview.open.tokens} / ${state.maxTokens} tokens`;
  count.className = `count${preview.open.tokens > state.maxTokens ? " over" : ""}`;
  rendered.textContent = preview.open.rendered || "Nothing: this card has no text.";
}

// --- Simulator and checks ---

const openButton = (path: string, label: string) => h("button", { className: "link", onclick: () => select(path) }, label);

function renderPanel() {
  const typed = $<HTMLTextAreaElement>("sim-text").value.trim() !== "";
  $("sim").replaceChildren(
    ...preview.hits.map((hit) => h("div", { className: `hit${hit.triggered ? "" : " blocked"}` },
      h("span", { className: "status" }, hit.triggered ? `~${hit.tokens} tokens` : "blocked"),
      openButton(hit.path, hit.name),
      h("small", {}, hit.keys.length ? `matched ${hit.keys.join(", ")}` : "always active"),
      hit.scripted && h("small", {}, "its script is not simulated"),
      !hit.triggered && h("small", {}, `secondary keys found: ${hit.secondary.join(", ") || "none"}`))),
    ...(typed ? [h("div", { className: "total" }, preview.hits.length ? `~${preview.total} tokens injected` : "No entry triggers.")] : []));
  $("problem-count").textContent = preview.problems.length ? `(${preview.problems.length})` : "";
  $("problems").replaceChildren(...problemList());
}

/** The problems, each with a link to its card. */
function problemList(onOpen = () => {}): HTMLElement[] {
  if (!preview.problems.length) return [h("p", { className: "empty" }, "Nothing to report.")];
  return preview.problems.map((p) => {
    const card = cardAt(p.path);
    return h("div", { className: `problem ${p.level}` },
      h("span", { className: "level" }, p.level === "error" ? "Error: " : "Warning: "), p.message,
      p.path !== undefined && h("small", {}, card
        ? h("button", { type: "button", className: "link", onclick: () => { onOpen(); select(card.path); } }, nameOf(card)) : p.path));
  });
}

// --- Header ---

async function copyJson(acceptIds = false): Promise<void> {
  if (drafts.size) return toast(`Save or revert first: ${[...drafts.keys()].join(", ")}`);
  const result = await api<BuildResult>("build", { acceptIds });
  if (result.errors.length) {
    toast(`Not exported, ${result.errors.length} error(s) to fix: ${result.errors.map((e) => `${e.path}: ${e.message}`).join("; ")}`);
  } else if (result.idErrors.length) {
    const accepted = await ask("Some ids changed or are gone", "Accept and copy",
      h("p", {}, "JanitorAI recognizes entries by their id. Accept only if you meant to delete or replace these:"),
      messageList(result.idErrors.map((p) => (p.path ? `${p.path}: ${p.message}` : p.message))));
    if (accepted) await copyJson(true);
  } else if (result.json) {
    try { await navigator.clipboard.writeText(result.json); }
    catch {
      const text = h("textarea", { value: result.json, rows: 10, readOnly: true, autofocus: true, onfocus: () => text.select() });
      await ask("Copy the JSON by hand", "Done",
        h("p", {}, "The browser refused access to the clipboard. Press Ctrl+C, or use dist/lorebook.json."), text);
      return;
    }
    const waiting = result.withoutId.length
      ? ` ${result.withoutId.length} without an id: once this is saved on JanitorAI, copy its JSON from there and import it here.` : "";
    toast(`${result.count} entries copied${result.disabled ? `, ${result.disabled} of them disabled` : ""} (~${result.tokens} tokens).${waiting}`);
  }
}

/** Asks which version to keep of each field changed on both sides. Undefined if the user cancels. */
async function settle(conflicts: ImportResult["conflicts"]): Promise<Record<string, Side> | undefined> {
  const radios: HTMLInputElement[] = [];
  const option = (key: string, side: Side, title: string, text: Piece[]) => {
    const radio = h("input", { type: "radio", name: key, value: side, required: true });
    radios.push(radio);
    return h("label", { className: "version" }, h("span", {}, radio, title), h("pre", {},
      ...text.map((p) => p.changed ? h("mark", {}, p.text.replaceAll("\n", "↵\n")) : p.text)));
  };
  const all = (side: Side, label: string) => h("button", {
    type: "button", onclick: () => { for (const r of radios) r.checked = r.value === side; },
  }, label);
  const confirmed = await ask("Changed on both sides", "Import",
    h("p", {}, "These were edited both here and on JanitorAI since the last exchange. Choose what to keep: the differences are underlined. Nothing is imported yet."),
    conflicts.length > 1 && h("div", { className: "actions" }, all("local", "Keep all mine"), all("online", "Take all from JanitorAI")),
    h("div", { className: "report" }, ...conflicts.map((c) => {
      const [local, online] = diffWords(c.local, c.online);
      return h("fieldset", {},
      h("legend", {}, `${c.name}: ${c.field}`), c.note !== undefined && h("p", {}, c.note),
      h("div", { className: "versions" }, option(c.key, "local", "Mine", local), option(c.key, "online", "JanitorAI", online)));
    })));
  return confirmed ? Object.fromEntries(radios.filter((r) => r.checked).map((r) => [r.name, r.value as Side])) : undefined;
}

async function importFile(data: unknown, options: ImportOptions = {}): Promise<void> {
  const result = await api<ImportResult>("import", { data, ...options });
  if (result.trashed.length) {
    const boxes = result.trashed.map((t) => ({ t, box: h("input", { type: "checkbox" }) }));
    if (!await ask("Some cards are in your trash can", "Continue",
      h("p", {}, "They are still on JanitorAI. Tick the ones to restore. The others stay in the trash can, and will be gone from JanitorAI once you paste your next export there."),
      h("div", { className: "report" }, ...boxes.map(({ t, box }) => h("label", { className: "checkbox" }, box, t.name))))) return;
    // Areas first, so that their places go back to them.
    const chosen = boxes.filter(({ box }) => box.checked).map(({ t }) => t).sort((a, b) => Number(isArea(b.path)) - Number(isArea(a.path)));
    for (const t of chosen) await api("restore", { file: t.file });
    return importFile(data, { ...options, skipTrashed: true });
  }
  if (result.conflicts.length) {
    const keep = await settle(result.conflicts);
    return keep && importFile(data, { ...options, keep });
  }
  if (result.errors.length) {
    const retry = await ask("Nothing was imported", result.needsAcceptIds ? "Accept the new ids" : "OK", messageList(result.errors));
    if (retry && result.needsAcceptIds) await importFile(data, { ...options, acceptIds: true });
    return;
  }
  pastedJson = "";
  await refresh();
  await ask("Import done", "OK", h("p", {}, `${result.updated} card(s) updated, ${result.created} new${result.toSort ? `, ${result.toSort} of them in the inbox to be sorted` : ""}.`), messageList(result.messages));
}

/** What the user is importing, kept until it is imported so that an error never loses it. */
let pastedJson = "";

async function importWorld() {
  const checkDrafts = () => { if (drafts.size) throw new Error(`Save or revert first: ${[...drafts.keys()].join(", ")}`); };
  checkDrafts();
  const text = h("textarea", {
    value: pastedJson, rows: 12, required: true, autofocus: true, spellcheck: false, placeholder: "Paste the JSON here",
    oninput: () => { pastedJson = text.value; }, onfocus: () => text.select(),
  });
  const file = h("input", { type: "file", accept: ".json,application/json", hidden: true });
  file.onchange = () => void attempt(async () => {
    const chosen = file.files?.[0];
    if (!chosen) return;
    text.value = pastedJson = await chosen.text();
    file.value = ""; // so that the same file can be loaded again
  });
  await askUntilDone("Import JSON", "Import", [
    h("p", {}, "Paste your lorebook's JSON from JanitorAI, or load it from a file. Nothing changes until you click Import."),
    text, file,
    h("div", {}, h("button", { type: "button", onclick: () => file.click() }, "Load from file…")),
  ], async () => {
    checkDrafts();
    let data: unknown;
    try { data = JSON.parse(text.value.replace(/^\uFEFF/, "")); }
    catch (e) { throw new Error(`This JSON is incomplete or damaged, nothing was imported. Copy all of it, from the first character to the last. (${(e as Error).message})`); }
    await importFile(data);
  });
}

const newCardTitle = (dir: string) => dir === CHARACTERS ? "New character" : dir === DRAFTS ? "New draft" : `New card in ${folderLabel(dir)}`;

/** Asks for a name, then creates and opens the card. `dir`: see NewCard. */
async function createNew(kind: NewCard["kind"], dir?: string) {
  const title = kind === "world" ? "Describe the world" : kind === "area" ? (dir ? `Describe ${areaName(dir)}` : "New area")
    : dir!.endsWith("/poi") ? `New place in ${folderLabel(dir!)}` : newCardTitle(dir!);
  const name = h("input", { required: true, autofocus: true, value: kind === "world" ? state.name : kind === "area" && dir ? areaName(dir) : "" });
  if (!await ask(title, "Create", field("Name", name))) return;
  const { path } = await api<{ path: string }>("create", { name: name.value, kind, dir } satisfies NewCard);
  openPath = path;
  trashOpen = false;
  reveal(path);
  await refresh();
}

// --- Worlds ---

const openInPage = (root: string) => location.assign(`/?world=${encodeURIComponent(root)}`);
const editedOn = (w: WorldInfo) => `edited ${new Date(w.lastEdited).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}`;

/** A dialog that stays open, with its error, until the action works or the user cancels. */
async function askUntilDone(title: string, confirm: string, content: Child[], action: () => Promise<void>) {
  const error = h("p", { className: "form-error", role: "alert" });
  while (await ask(title, confirm, ...content, error)) {
    try { return await action(); }
    catch (e) { error.textContent = e instanceof TypeError ? "Lore Builder does not answer. Is it still running?" : (e as Error).message; }
  }
}

/**
 * Browses the folders of the computer, since a web page cannot get a real path from the system's own dialog.
 * With `worlds`, clicking a world chooses it. Otherwise, going to a folder chooses it.
 */
function folderPicker(worlds: boolean, choose: (path: string) => void) {
  const list = h("div", { className: "list" }), here = h("div", { className: "path" });
  const show = async (path?: string) => {
    const folder = await api<FolderList>("folder", { path });
    here.textContent = folder.path || "This computer";
    const go = (to: string) => void attempt(async () => { const shown = await show(to); if (!worlds) choose(shown); });
    const parent = folder.parent;
    list.replaceChildren(
      ...(parent === null ? [] : [h("button", { type: "button", className: "folder", onclick: () => go(parent) }, "↑ Parent folder")]),
      ...folder.folders.map((f) => {
        const selectable = worlds && f.kind !== "folder";
        const button = h("button", {
          type: "button", className: "folder", title: f.path,
          onclick: () => {
            if (!selectable) return go(f.path);
            choose(f.path);
            for (const b of list.querySelectorAll("button")) b.setAttribute("aria-pressed", String(b === button));
          },
        }, h("span", {}, f.name), f.kind === "world" && h("span", { className: "badge" }, "world"),
          f.kind === "cards" && h("span", { className: "badge" }, "cards"),
          !selectable && h("span", { className: "mark" }, "›"));
        return button;
      }),
      !folder.folders.length ? h("div", { className: "empty" }, "No folder here") : "");
    list.scrollTop = 0;
    return folder.path;
  };
  return { element: h("div", { className: "picker" }, here, list), show };
}

async function newWorld() {
  const home = await api<Home>("home");
  const name = h("input", { required: true, autofocus: true });
  // The end of the path follows the name, until the user writes another one.
  let parent = home.defaultFolder, follows = true;
  const folder = h("input", { required: true });
  const suggest = () => {
    if (follows) folder.value = parent && parent.replace(/[\\/]+$/, "") + home.separator + folderName(name.value);
    folder.scrollLeft = folder.scrollWidth; // a long path would hide its end
  };
  suggest();
  name.oninput = suggest;
  folder.oninput = () => {
    const end = folder.value.lastIndexOf(home.separator) + 1;
    follows = end > 0 && folder.value.slice(end) === folderName(name.value);
    if (follows) parent = folder.value.slice(0, end);
  };
  const picker = folderPicker(false, (path) => { parent = path; follows = true; suggest(); });
  picker.element.hidden = true;
  const browse = h("button", { type: "button", onclick: () => void attempt(async () => {
    picker.element.hidden = !picker.element.hidden;
    if (!picker.element.hidden) await picker.show(folder.value);
  }) }, "Browse…");
  await askUntilDone("Create new world", "Create", [
    field("World name", name),
    h("div", { className: "field" }, h("span", {}, "Target folder"), h("div", { className: "with-button" }, folder, browse)),
    picker.element,
  ], async () => openInPage((await api<{ root: string }>("world/create", { name: name.value, folder: folder.value })).root));
}

async function openWorld() {
  const home = await api<Home>("home");
  const folder = h("input", { required: true, placeholder: "Select a world below, or paste the path of its folder" });
  const picker = folderPicker(true, (path) => { folder.value = path; });
  const last = home.recent[0]?.root;
  await picker.show(last ? last.slice(0, last.lastIndexOf(home.separator)) || home.separator : home.defaultFolder);
  await askUntilDone("Open existing world", "Open", [field("World folder", folder), picker.element], async () => {
    const opened = await api<Opened>("world/open", { path: folder.value });
    if ("root" in opened) return openInPage(opened.root);
    const name = h("input", { required: true, value: opened.suggestedName, autofocus: true });
    await askUntilDone("Turn this folder into a world?", "Create world.yaml", [
      h("p", {}, "It has cards but no world.yaml, the file that holds a world's name and settings. Your cards are not changed."),
      field("World name", name),
    ], async () => {
      const done = await api<Opened>("world/open", { path: folder.value, newName: name.value });
      if ("root" in done) openInPage(done.root);
    });
  });
}

async function worldSettings() {
  const name = h("input", { required: true, value: state.name });
  const limit = h("input", { type: "number", min: "1", required: true, value: String(state.maxTokens) });
  const generic = h("textarea", { rows: 3, value: state.genericKeys.join(", ") });
  await askUntilDone("World settings", "Save", [
    field("World name (its World card keeps its own name)", name),
    field("Warn when an entry is longer than (tokens)", limit),
    field("Words too common to be a key, separated by commas", generic),
  ], async () => {
    const genericKeys = [...new Set(generic.value.split(",").map((k) => k.trim()).filter(Boolean))];
    await api("settings", { name: name.value, maxTokens: limit.valueAsNumber, genericKeys });
    await refresh();
  });
}

const countOf = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

function problemSummary(): string {
  const errors = preview.problems.filter((p) => p.level === "error").length, warnings = preview.problems.length - errors;
  return [errors && countOf(errors, "error"), warnings && countOf(warnings, "warning")].filter(Boolean).join(", ") || "all good";
}

async function checkWorld() {
  await ask(`Check of ${state.name}: ${problemSummary()}`, "Close",
    h("p", {}, `${countOf(state.cards.length, "card")}, ${preview.entries} exported as entries, ~${preview.tokens} tokens in total.`),
    h("div", { className: "report" }, ...problemList(() => dismiss())));
}

function renderMenu(recent: WorldInfo[]) {
  const item = (label: string, action: () => unknown, note = "") => h("button", {
    onclick: () => { $("menu").hidePopover(); void attempt(async () => { await action(); }); },
  }, h("span", {}, label), note && h("span", { className: "mark" }, note));
  const others = recent.filter((w) => w.root !== state.root);
  $("menu").replaceChildren(
    item("New world…", newWorld), item("Open world…", openWorld),
    ...(!worldOpen() ? [] : [
      h("h3", {}, state.name),
      item("Check world", checkWorld, problemSummary()), item("World settings…", worldSettings),
      item("Import JSON…", importWorld), item("Copy JSON", () => copyJson()),
    ]),
    ...(!others.length ? [] : [h("h3", {}, "Recent worlds"), ...others.map((w) => {
      const button = item(w.name, () => openInPage(w.root));
      button.title = w.root;
      return button;
    })]));
}
$("menu").addEventListener("beforetoggle", (e) => {
  if ((e as ToggleEvent).newState !== "open") return;
  renderMenu([]);
  void attempt(async () => renderMenu((await api<Home>("home")).recent));
});

const worldOpen = () => state.root !== "";

async function showHome() {
  document.body.classList.add("no-world");
  document.title = "Lore Builder";
  const { recent } = await api<Home>("home");
  $("home").replaceChildren(
    h("h2", {}, "Lore Builder"),
    h("p", {}, "Write your JanitorAI lorebook card by card. Everything stays in a folder on your computer."),
    h("button", { className: "primary big", onclick: () => void attempt(newWorld) }, "Create new world"),
    h("button", { className: "big", onclick: () => void attempt(openWorld) }, "Open existing world"),
    ...(recent.length ? [h("h3", {}, "Recent worlds")] : []),
    ...recent.map((w) => h("button", { className: "recent", onclick: () => openInPage(w.root) }, w.name,
      h("small", {}, `${editedOn(w)} · ${w.root}`))));
  $("home").hidden = false;
}

// --- Start ---

$("copy").onclick = () => void attempt(() => copyJson());
$("filter").oninput = renderTree;
$("trash").onclick = showTrash;
$("sim-text").oninput = schedulePreview;
$("import").onclick = () => void attempt(importWorld);
document.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") { e.preventDefault(); void attempt(() => save()); }
});
window.addEventListener("beforeunload", (e) => { if (drafts.size) e.preventDefault(); });

async function openPage() {
  if (!worldRoot) return showHome();
  try { await api<State>("state?opening"); }
  catch (e) {
    if (!(e instanceof ApiError)) throw e;
    await showHome();
    return toast(e.message);
  }
  document.querySelector("main")!.hidden = false;
  await refresh();
  const events = new EventSource(`/api/events?world=${encodeURIComponent(worldRoot)}`);
  events.onmessage = () => { $("connection").textContent = ""; void attempt(() => refresh()); };
  events.onerror = () => { $("connection").textContent = "Lore Builder is not running anymore. Start it again to continue."; };
}
void attempt(openPage);
