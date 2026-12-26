import type { CardView, Home, Preview, State, ToolSettings } from "../api.js";
import type { AiContext, Suggestion } from "../core/ai.js";
import type { Meta } from "../core/card.js";
import { BOT_FIELDS, type BotField, filledPersona, GREETINGS, PERSONA } from "../core/bot-fields.js";
import type { Bot } from "../core/bots.js";
import type { Backup } from "../core/backup.js";
import { diffWords, type Piece } from "../core/diff.js";
import type { InsideTo, Moved, NewCard, Placed } from "../core/edit.js";
import type { BuildResult } from "../core/export.js";
import type { Downloaded } from "../core/download.js";
import type { Change, PublishOptions, PublishPlan, PublishResult } from "../core/publish.js";
import type { BotExport, SillyTavernResult } from "../core/sillytavern.js";
import type { ImportOptions, ImportResult, Side } from "../core/import.js";
import { folderName, janitorFile, sillyTavernFile } from "../core/names.js";
import { LANGUAGES } from "../core/languages.js";
import { mentionFinder, replaceName } from "../core/mentions.js";
import { addHeadings, beforeHeadings, CHARACTERS, headingsFor, headingsIn, headingsToFill, isOfType, LIST, listOf, LOCATIONS, mainTag, sameTag, sectionIn, sectionNamed, SECTIONS, typeOf, withMainTag, withoutEmptyHeadings } from "../core/sections.js";
import type { Trashed } from "../core/trash.js";
import { ancestorsOf, DRAFTS, folderOf, INBOX, insideOf, isCardPath, isInside, parentOf, placeOf, topOf, WORLD_CARD } from "../core/tree.js";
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

let state: State = { name: "", root: "", maxTokens: 400, defaultMaxTokens: 400, genericKeys: [], cards: [], invalid: [], sections: [], trash: [], bots: [], invalidBots: [], ai: { ready: false, canSetUp: false }, git: { repo: "", ownRepo: "" } };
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

async function api<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const headers = { "X-World": encodeURIComponent(worldRoot), "Content-Type": "application/json" };
  const res = await fetch(`/api/${path}`, body === undefined ? { headers } : { method: "POST", headers, body: JSON.stringify(body), signal });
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
const JUST_CLOSE = ["Close", "Done", "OK", "Not now"];

const GUIDE = "https://vmorsiani.github.io/lore-builder/";
/** The page of the guide about a window, by the start of its title. */
const HELP: [title: string, page: string][] = [
  ["Create new world", "first-world.html"], ["Import JSON", "janitorai.html"], ["Changed on both sides", "janitorai.html#you-changed-something-on-both-sides"], ["Export to JanitorAI", "janitorai.html#send-it-to-janitorai"],
  ["Export to SillyTavern", "sillytavern.html"], ["Get a world", "share.html"], ["Publish", "share.html#publish-with-git"], ["Write with AI", "ai.html"],
];
const helpLink = (page: string) => h("a", { className: "help", href: GUIDE + page, target: "_blank", rel: "noreferrer" }, "Help");

/** The link at the top follows what is on screen. */
$("help").addEventListener("click", () => {
  const section = $("settings").hidden ? undefined : $("settings").querySelector("h2")?.textContent ?? "";
  const page = section !== undefined ? { AI: "ai.html#set-it-up", Git: "share.html#publish-with-git", Network: "devices.html" }[section] ?? ""
    : !worldOpen() ? "" : trashOpen ? "help.html#i-lost-a-card-or-a-text" : tab === "bots" ? "sillytavern.html#the-bots" : "first-world.html#write-a-card";
  $<HTMLAnchorElement>("help").href = GUIDE + page;
});

interface Choice<T> { label: string; value: T; className?: string }

/**
 * Shows the choices as buttons, the first one being also the answer to Enter. Undefined if the user cancels.
 * Resolves at once, without waiting for the dialog's close event, which can come late.
 */
function choose<T>(title: string, choices: Choice<T>[], ...content: Child[]): Promise<T | undefined> {
  dismiss();
  const help = HELP.find(([start]) => title.startsWith(start));
  const dialog = $<HTMLDialogElement>("dialog"), [first, ...others] = choices as [Choice<T>, ...Choice<T>[]];
  return new Promise((done) => {
    const finish = (answer?: T) => { dismiss = () => {}; dialog.close(); done(answer); };
    dismiss = () => finish();
    dialog.oncancel = (e) => { e.preventDefault(); finish(); };
    dialog.replaceChildren(h("form", { onsubmit: (e: Event) => { e.preventDefault(); finish(first.value); } },
      help && helpLink(help[1]), h("h2", {}, title), ...content,
      h("div", { className: "actions" },
        h("button", { className: `${first.className ?? "primary"} push` }, first.label),
        ...others.map((c) => h("button", { type: "button", className: c.className ?? "", onclick: () => finish(c.value) }, c.label)),
        !choices.some((c) => JUST_CLOSE.includes(c.label)) && h("button", { type: "button", onclick: () => finish() }, "Cancel"))));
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
const isDraft = (path: string) => topOf(path) === DRAFTS;
/** What is inside a card, at any depth. */
const allInside = (path: string) => state.cards.filter((c) => isInside(c.path, path));

const value = (card: CardView, field: string) => {
  const fields = drafts.get(card.path)?.fields;
  return fields && field in fields ? fields[field] : card.meta[field];
};
/** Whether a list can show this card: the one of its parent, or directly in a section, the one of the world. Locations are its usual list. */
const isListed = (card: CardView) => {
  if (parentOf(card.path) || folderOf(card.path) === LOCATIONS) return true;
  const world = cardAt(WORLD_CARD), dir = folderOf(card.path);
  return world !== undefined && dir !== "" && !dir.startsWith("_")
    && [...bodyOf(world).matchAll(new RegExp(LIST, "gi"))].some(([, type]) => type === undefined || isOfType(tagsOf(card), type));
};
const bodyOf = (card: CardView) => drafts.get(card.path)?.body ?? card.body;
const nameOf = (card: CardView) => String(value(card, "name") ?? card.name);
const tagsOf = (card: CardView) => ((value(card, "tags") as unknown[] | null) ?? card.folderTags).map(String);
/** The name of a type for a single card: its tag. */
const typeName = (tag: string) => tag.charAt(0).toUpperCase() + tag.slice(1);
const iconOf = (card: CardView) => typeOf(tagsOf(card)).icon;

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
  if (field === "tags") { showType(); showHeadings(); }
  changed(card);
}

function changeBody(card: CardView, text: string) {
  const draft = draftOf(card);
  if (text === card.body) delete draft.body;
  else draft.body = text;
  showHeadings();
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

/** Saves a card, and returns where it is now. Nothing if it was not saved. */
async function save(path = openPath): Promise<string | undefined> {
  const draft = path && drafts.get(path);
  if (!path || !draft) return;
  if (!cardAt(path)) return void toast(`${path} no longer exists on disk`);
  const sent = JSON.stringify(draft);
  let saved: Placed;
  try {
    saved = await api<Placed>("save", { path, hash: draft.hash, edit: { fields: draft.fields, body: draft.body } });
  } catch (e) {
    if (e instanceof ApiError && e.status === 409) return void await refresh();
    throw e;
  }
  // Text typed while saving stays a draft, now on top of the saved version.
  const typedMeanwhile = JSON.stringify(draft) !== sent;
  if (!typedMeanwhile) drafts.delete(path);
  if (saved.path !== path) { // its main tag changed
    await follow(saved.moved);
    toast(`${nameAt(saved.path)} moved to ${placeName(placeOf(saved.path))}, for its type`);
    return saved.path;
  }
  await refresh(false); // the form already shows what was saved
  if (typedMeanwhile) {
    const card = cardAt(path);
    if (card) draft.hash = card.hash;
    renderActions();
  } else if (path === openPath && draft.body !== undefined && cardAt(path)?.body !== draft.body.trim()) {
    renderEditor(); // a list was added to the text
  }
  return saved.path;
}

/** Reads the cards again after some of them moved, and keeps what was open and unsaved. */
async function follow(moved: Moved) {
  const upToDate: string[] = [];
  const unsaved = Object.entries(moved).flatMap(([from, to]) => {
    const draft = drafts.get(from);
    if (!draft) return [];
    if (cardAt(from)?.hash === draft.hash) upToDate.push(to);
    drafts.delete(from);
    return [[to, draft] as const];
  });
  for (const [to, draft] of unsaved) drafts.set(to, draft);
  openPath = openPath && (moved[openPath] ?? openPath);
  if (openPath) reveal(openPath);
  await refresh();
  // Moving a card can rewrite its header: that is not a change made by someone else.
  for (const path of upToDate) { const card = cardAt(path); if (card) drafts.get(path)!.hash = card.hash; }
  renderActions();
}

async function move(path: string, to: string) {
  const card = cardAt(path);
  if (!card || placeOf(path) === to) return;
  const { path: now, moved } = await api<Placed>("move", { path, hash: card.hash, to });
  reveal(now);
  await follow(moved);
  const by = offBy(now);
  toast(to === DRAFTS ? `${nameAt(now)} is now a draft: it is exported as disabled`
    : `${nameAt(now)} moved to ${placeName(to)}${by ? `. ${nameOf(by)} is off, so this card is off too until you turn it on` : ""}`);
}

/** The card's own switch. A draft is always off. */
const isEnabled = (card: CardView) => !isDraft(card.path) && card.meta.enabled !== false;
/** The closest card that contains this one and is off, which turns it off too whatever its own switch. */
const offBy = (path: string) => isDraft(path) ? undefined
  : ancestorsOf(path).map(cardAt).find((c) => c !== undefined && !isEnabled(c));
/** For the tree, where drafts have their own mark. */
const isOff = (card: CardView) => !isDraft(card.path) && (!isEnabled(card) || offBy(card.path) !== undefined);

/** Turns a card on or off at once. Unsaved changes stay unsaved. A draft that is turned on goes to the inbox. */
async function toggle(card: CardView) {
  if (isDraft(card.path)) {
    await move(card.path, INBOX);
    return toast(`${nameOf(card)} is enabled. Moved to inbox`);
  }
  const { path, hash } = card, enabled = !isEnabled(card), draft = drafts.get(path);
  await api("save", { path, hash, edit: { fields: { enabled } } });
  await refresh(false);
  const now = cardAt(path);
  if (draft && now && draft.hash === hash) draft.hash = now.hash;
  if (openPath === path) renderEditor();
  renderTree();
  const inside = allInside(path).length;
  toast(inside ? `${nameOf(card)} is ${enabled ? "on. What is inside follows its own switch again" : `off, with the ${countOf(inside, "card")} inside`}`
    : `${nameOf(card)} is ${enabled ? "on" : "off"}`);
}

function enabledSwitch(card: CardView): HTMLElement {
  const input = h("input", { type: "checkbox", checked: isEnabled(card) });
  input.setAttribute("role", "switch");
  input.onchange = () => void attempt(async () => {
    try { await toggle(current(card)); } finally { const now = cardAt(card.path); if (now) input.checked = isEnabled(now); }
  });
  return h("label", { className: `switch${offBy(card.path) ? " overruled" : ""}`, title: isDraft(card.path) ? "Turn on: the draft goes to the inbox" : "Turn the entry on or off" }, "Enabled", input);
}

async function remove(card: CardView) {
  const inside = allInside(card.path);
  const kept = "You can restore it from the trash can, at the bottom left.";
  const note = [card, ...inside].some((c) => c.meta.id)
    ? `${kept} JanitorAI knows these entries: you will be asked to confirm at the next export to JanitorAI.` : kept;
  let insideTo: InsideTo | undefined;
  if (inside.length) {
    insideTo = await choose<InsideTo>(`Remove ${nameOf(card)}: what about the cards inside?`, [
      { label: isDraft(card.path) ? "Keep them as drafts" : "Move them to the inbox", value: "inbox" },
      { label: "Remove them too", value: "trash", className: "remove" },
    ], h("p", {}, `It contains ${countOf(inside.length, "card")}:`),
      h("div", { className: "report" }, messageList(inside.map((c) => `${iconOf(c)} ${nameOf(c)}`))), h("p", {}, note));
    if (!insideTo) return;
  } else if (!await choose(`Remove ${nameOf(card)}?`, [{ label: "Remove", value: true, className: "remove" }], h("p", {}, note))) return;
  const { moved } = await api<{ moved: Moved }>("remove", { path: card.path, hash: current(card).hash, insideTo });
  for (const { path } of [card, ...inside]) if (!moved[path]) drafts.delete(path);
  await follow(moved);
}

function select(path: string) {
  openPath = path;
  tab = "world";
  trashOpen = false;
  reveal(path);
  renderBots();
  renderTree();
  renderEditor();
  schedulePreview();
}

// --- What is open, in the address of the page: to reload it, and for Back and Forward ---

interface Place { card?: string; bot?: string; view?: string }

function placeInAddress(): Place {
  const params = new URLSearchParams(location.search), get = (name: string) => params.get(name) ?? undefined;
  return { card: get("card"), bot: get("bot"), view: get("view") };
}

function placeShown(): Place {
  if (trashOpen) return { view: "trash" };
  if (tab === "bots") return botAt(openBot) ? { bot: openBot } : { view: "bots" };
  return cardAt(openPath) ? { card: openPath } : {};
}

/** Writes what is shown in the address. What was there may have been moved, renamed or removed: then there is nothing to go back to. */
function updateAddress() {
  const before = placeInAddress(), now = placeShown();
  if (before.card === now.card && before.bot === now.bot && before.view === now.view) return;
  const gone = (before.card !== undefined && !cardAt(before.card)) || (before.bot !== undefined && !botAt(before.bot));
  const address = Object.entries({ world: worldRoot, ...now }).filter(([, v]) => v !== undefined)
    .map(([name, v]) => `${name}=${encodeURIComponent(v!).replaceAll("%2F", "/")}`).join("&");
  history[gone ? "replaceState" : "pushState"](null, "", `/?${address}`);
}

/** Shows what the address says, or the world alone if it is no longer there. */
function showAddress() {
  const { card, bot, view } = placeInAddress();
  trashOpen = view === "trash";
  tab = bot !== undefined || view === "bots" ? "bots" : "world";
  if (tab === "bots") openBot = botAt(bot)?.file;
  else openPath = cardAt(card)?.path;
  if (openPath) reveal(openPath);
  renderTree();
  renderBots();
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
  renderBots();
  if (tab === "bots") {
    const bot = botAt(openBot), changed = bot?.file !== botForm?.file || bot?.hash !== botForm?.hash;
    if (trashOpen || (changed && !(openBot && botDrafts.has(openBot) && botForm?.file === openBot))) renderEditor();
    else renderActions();
    if (bot && bot.image !== botForm?.image) showBotImage();
    return schedulePreview();
  }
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
    renderMentions();
  }), 150);
}

// --- Tree ---

/** The name of a card, or of its folder when it has no card. */
const nameAt = (path: string) => { const card = cardAt(path); return card ? nameOf(card) : insideOf(path).split("/").at(-1)!; };

/** The world as the tree shows it: its card's name, or else the one in its settings. */
const worldLabel = () => {
  const card = cardAt(WORLD_CARD);
  return (card && nameOf(card).trim()) || state.name;
};

/** The name of a destination: a card, a section, the inbox or the drafts. */
const placeName = (to: string) => isCardPath(to) ? nameAt(to)
  : { [INBOX]: "Inbox, to be sorted", [DRAFTS]: "Drafts" }[to] ?? (to ? sectionType(to).label : "world");

/** The name and icon of a section, or for a tag that this tool does not know, that tag. */
function sectionType(dir: string): { icon: string; label: string } {
  return sectionIn(dir) ?? typeOf(state.cards.filter((c) => folderOf(c.path) === dir).map(tagsOf).find((t) => t.length) ?? [dir]);
}

/** The sections of the world, in the order of the tree. */
const sectionsShown = () => {
  const rank = (dir: string) => { const i = SECTIONS.findIndex((s) => s.dir === dir); return i < 0 ? SECTIONS.length : i; };
  return state.sections.toSorted((a, b) => rank(a) - rank(b) || a.localeCompare(b));
};

/** Asks for a type of card and adds its section. */
async function addSection() {
  const missing = SECTIONS.filter((s) => !state.sections.includes(s.dir));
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

/** Cards and sections closed in the tree, remembered by the browser for each world. */
const closed = {
  key: () => `closed:${state.root}`,
  read(): string[] { return JSON.parse(localStorage.getItem(this.key()) ?? "[]"); },
  write(places: string[]) { localStorage.setItem(this.key(), JSON.stringify(places)); },
  set(place: string, isClosed: boolean) {
    const others = this.read().filter((p) => p !== place);
    this.write(isClosed ? [...others, place] : others);
  },
};

/** Makes a card visible in the tree. */
function reveal(path: string) {
  for (const place of [topOf(path), ...ancestorsOf(path)]) closed.set(place, false);
}

/** What is directly in each destination, in the order of the tree. Folders of cards without their own card are there too. */
function childrenByPlace(): Map<string, string[]> {
  const paths = new Set(state.cards.flatMap((c) => (c.path === WORLD_CARD ? [] : [c.path, ...ancestorsOf(c.path)])));
  const places = new Map<string, string[]>();
  for (const path of paths) places.set(placeOf(path), [...(places.get(placeOf(path)) ?? []), path]);
  const number = (path: string, field: string) => { const card = cardAt(path); return Number((card && value(card, field)) ?? Infinity); };
  const compare = (a: number, b: number) => (a === b ? 0 : a - b);
  const rank = (path: string) => { const card = cardAt(path); return card ? typeOf(tagsOf(card)).rank : 0; };
  for (const [place, inside] of places) {
    // As in the generated list. Elsewhere, there is no list: as in the lorebook.
    const field = isCardPath(place) || place === LOCATIONS ? "rank" : "order";
    inside.sort((a, b) => (isCardPath(place) ? rank(a) - rank(b) : 0) || compare(number(a, field), number(b, field)) || nameAt(a).localeCompare(nameAt(b)));
  }
  return places;
}

function cardButton(card: CardView): HTMLElement {
  const own = preview.problems.filter((p) => p.path === card.path), by = offBy(card.path), world = card.path === WORLD_CARD;
  const level = own.some((p) => p.level === "error") ? "error" : own.length ? "warning" : undefined;
  // Not a <button>: Firefox does not let users drag buttons.
  const button = h("div", {
    className: `card${isOff(card) ? " off" : ""}`,
    title: `${world ? worldLabel() : nameOf(card)}\n${card.path}`, draggable: !world, tabIndex: 0,
    onclick: () => select(card.path),
    onkeydown: (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); select(card.path); } },
    ondragstart: (e) => { dragged = card.path; e.dataTransfer!.effectAllowed = "move"; e.dataTransfer!.setData("text/plain", card.path); setTimeout(showTargets); },
    ondragend: () => { dragged = undefined; renderTree(); },
  },
    !world && h("span", { className: "type", title: typeOf(tagsOf(card)).label }, iconOf(card)),
    h("span", { className: "label" }, world ? worldLabel() : nameOf(card)),
    drafts.has(card.path) && h("span", { className: "mark" }, "unsaved"),
    isDraft(card.path) && h("span", { className: "mark", title: "Exported as disabled" }, "draft"),
    isOff(card) && h("span", { className: "mark", title: by ? `Off because ${nameOf(by)} is off` : "Disabled" }, by ? "parent off" : "off"),
    isListed(card) && !isOff(card) && !withoutEmptyHeadings(bodyOf(card)).trim() && h("span", { className: "mark", title: "It has no text: only a line in a list" }, "list only"),
    level && h("span", { className: `mark ${level}`, title: own.map((p) => p.message).join("\n") }, level === "error" ? "error" : String(own.length)));
  button.dataset.key = card.path;
  button.setAttribute("role", "button");
  button.setAttribute("aria-current", String(card.path === openPath));
  return button;
}

/** Stands for the card of the world or of a folder that has none yet. Clicking it creates the card. */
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

/** Whether the dragged card can go to `to`: not where it already is, nor inside itself. */
const canDrop = (to: string) => dragged !== undefined && placeOf(dragged) !== to && to !== dragged && !isInside(to, dragged);

/** Shows where the dragged card can be dropped, and what moves with it. */
function showTargets() {
  if (!dragged) return;
  $("tree").classList.add("dragging");
  for (const el of document.querySelectorAll<HTMLElement>("#tree [data-to]")) {
    const to = el.dataset.to!;
    el.classList.toggle("target", canDrop(to));
    el.classList.toggle("moving", to === dragged || isInside(to, dragged));
  }
}

/** Lets cards be dropped on `el` to move them to `to`. */
function dropTarget(el: HTMLElement, to: string): HTMLElement {
  el.dataset.to = to;
  el.ondragover = (e) => {
    if (!canDrop(to)) return;
    e.preventDefault();
    el.classList.add("drop");
  };
  el.ondragleave = (e) => { if (!el.contains(e.relatedTarget as Node | null)) el.classList.remove("drop"); };
  el.ondrop = (e) => {
    e.preventDefault();
    const path = dragged;
    dragged = undefined;
    renderTree();
    if (path) void attempt(() => move(path, to));
  };
  return el;
}

function renderTree() {
  if (dragged) return; // rebuilding the tree would cancel the drag
  $("tree").classList.remove("dragging");
  const query = $<HTMLInputElement>("filter").value.trim().toLowerCase();
  const matches = (c: CardView) => [nameOf(c), c.path.split("/").at(-1)!, ...((value(c, "keys") as unknown[] | null) ?? [])]
    .some((s) => String(s).toLowerCase().includes(query));
  // A card that matches is shown with the ones that contain it.
  const shown = new Set(query ? state.cards.filter(matches).flatMap((c) => [c.path, ...ancestorsOf(c.path)]) : []);
  const places = childrenByPlace(), closedPlaces = new Set(closed.read());
  const isOpen = (place: string) => query !== "" || !closedPlaces.has(place);
  const cardsIn = (place: string) => (places.get(place) ?? []).filter((path) => !query || shown.has(path));
  const inner = (paths: string[]) => paths.length > 0 && h("div", { className: "children" }, ...paths.map(node));
  const closedCount = (place: string, count: number) => !isOpen(place) && count > 0 && h("span", { className: "mark count-inside" }, String(count));

  const node = (path: string): HTMLElement => {
    const card = cardAt(path), inside = cardsIn(path), open = isOpen(path);
    const unreadable = state.invalid.some((i) => i.path === path);
    return h("div", { className: "node" },
      dropTarget(h("div", { className: "row-line" },
        inside.length ? toggleButton(path, nameAt(path), open) : h("span", { className: "no-toggle" }),
        card ? cardButton(card) : unreadable ? h("span", { className: "card" }, nameAt(path), h("span", { className: "mark error" }, "unreadable"))
          : missingButton(nameAt(path), () => createMissing(path)),
        closedCount(path, allInside(path).length),
        card && addButton(`New card in ${nameAt(path)}`, () => createNew(path))), path),
      open && inner(inside));
  };

  const group = (dir: string) => {
    const cards = cardsIn(dir), isSection = !dir.startsWith("_"), open = isOpen(dir);
    if (query && !cards.length) return [];
    const { icon, label } = isSection ? sectionType(dir) : { icon: "", label: placeName(dir) };
    const isRemovable = isSection && dir !== CHARACTERS && dir !== LOCATIONS && ![...state.cards, ...state.invalid].some((c) => topOf(c.path) === dir);
    return [h("div", { className: "group" },
      dropTarget(h("div", { className: "row-line heading" },
        cards.length ? toggleButton(dir, label, open) : h("span", { className: "no-toggle" }),
        h("h3", {}, icon ? `${icon} ${label}` : label),
        closedCount(dir, state.cards.filter((c) => topOf(c.path) === dir).length),
        isRemovable && h("button", { className: "icon", title: `Remove the empty section ${label}`, ariaLabel: `Remove the empty section ${label}`, onclick: () => void attempt(() => removeSection(dir)) }, "×"),
        dir !== INBOX && addButton(newCardTitle(dir), () => createNew(dir))), dir),
      dir === INBOX && open && h("p", { className: "hint" }, "These cards have no type yet. Drag each one to a section, or open it and choose its Type."),
      dir === DRAFTS && open && cards.length > 0 && h("p", { className: "hint" }, "Exported as disabled: they never trigger. To publish one, drag it to a section or to a card."),
      open && inner(cards),
      !cards.length && h("div", { className: "empty" }, dir === DRAFTS ? "Drag a card here to work on it" : "No card yet"))];
  };

  const world = cardAt(WORLD_CARD), loose = cardsIn("");
  const worldGroup = h("div", { className: "group world" },
    h("div", { className: "row-line heading" },
      world ? cardButton(world) : missingButton(worldLabel(), () => createWorldCard()),
      addButton("Add a section", addSection)),
    ...sectionsShown().flatMap(group));

  const keyOf = (el: Element | null | undefined) => el instanceof HTMLElement ? el.dataset.key ?? el.title : "";
  const focused = keyOf(document.activeElement?.closest(TREE_ITEMS));
  $("tree").replaceChildren(worldGroup, ...(places.has(INBOX) ? group(INBOX) : []), ...group(DRAFTS),
    ...(loose.length ? [h("div", { className: "group" }, h("p", { className: "hint" }, "Files outside any section:"), inner(loose))] : []),
    ...state.invalid.map((i) => h("div", { className: "group" },
      h("div", { className: "empty" }, h("span", { className: "mark error" }, "unreadable "), `${i.path}: ${i.message}`))));
  const foldable = [...places.keys()].filter(Boolean), fold = $<HTMLButtonElement>("fold"), anyClosed = foldable.some((p) => closedPlaces.has(p));
  fold.textContent = anyClosed ? "▸" : "▾";
  fold.title = fold.ariaLabel = anyClosed ? "Open all" : "Close all";
  fold.disabled = query !== "" || !foldable.length;
  fold.onclick = () => { closed.write(anyClosed ? [] : foldable); renderTree(); };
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
  if (name === "tags") showTags = draw;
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

/** The type of the open card, always up to date with its tags. */
let showType = () => {};

function typeInput(card: CardView): HTMLSelectElement {
  const select = h("select"), key = (tag = "") => tag.trim().toLowerCase();
  const mainOf = (c: CardView) => { const tags = tagsOf(c); return tags[mainTag(tags)] ?? ""; };
  showType = () => {
    const now = current(card), own = mainOf(now);
    // The spelling already used in this world, for a tag as for its section.
    const used = new Map(state.cards.map(mainOf).filter(Boolean).map((t) => [key(t), t]));
    const others = [...new Set([...used.values(), own])].filter((t) => t && !SECTIONS.some((s) => sameTag(s.tag, t)));
    select.replaceChildren(
      ...(own ? [] : [h("option", { value: "" }, "Choose…")]),
      ...SECTIONS.map((s) => h("option", { value: used.get(key(s.tag)) ?? s.tag }, `${s.icon} ${typeName(s.tag)}`)),
      ...others.map((t) => h("option", { value: t }, `${typeOf([t]).icon} ${typeName(t)}`)));
    select.value = [...select.options].find((o) => sameTag(o.value, own))?.value ?? "";
  };
  showType();
  select.onchange = () => {
    const now = current(card), next = withMainTag(tagsOf(now), select.value);
    change(now, "tags", same(next, now.folderTags) ? null : next);
    showTags();
  };
  return select;
}
/** Draws the tags of the open card again. */
let showTags = () => {};

/** Every place the card can go to: the sections, and any card that is not itself or inside it. */
function placeInput(card: CardView): HTMLSelectElement {
  const places = childrenByPlace();
  const cardsIn = (place: string, depth: number): HTMLOptionElement[] => (places.get(place) ?? []).flatMap((path) => {
    const inside = cardAt(path);
    return path === card.path ? [] : [
      h("option", { value: path, disabled: !inside }, `${"\u2003".repeat(depth)}${inside ? iconOf(inside) : ""} ${nameAt(path)}`), ...cardsIn(path, depth + 1)];
  });
  const select = h("select", {}, ...[...sectionsShown(), INBOX, DRAFTS].flatMap((dir) =>
    [h("option", { value: dir }, dir.startsWith("_") ? placeName(dir) : `${placeName(dir)} (section)`), ...cardsIn(dir, 1)]));
  select.value = placeOf(card.path);
  select.onchange = () => void attempt(async () => {
    try { await move(card.path, select.value); } finally { select.value = placeOf(openPath ?? card.path); }
  });
  return select;
}

/** Writes an automatic list where the cursor is. */
function insertList(card: CardView, body: HTMLTextAreaElement, list: string) {
  body.setRangeText(list, body.selectionStart, body.selectionEnd, "end");
  changeBody(current(card), body.value);
  body.focus();
}

/** Inserts an automatic list of any type, so that nobody has to learn how to write it. */
function listMenu(card: CardView, body: HTMLTextAreaElement): HTMLElement {
  const used = [...new Set(state.cards.map((c) => { const tags = tagsOf(c); return tags[mainTag(tags)]?.trim() ?? ""; }))];
  const tags = [...SECTIONS.map((s) => s.tag), ...used.filter((t) => t && !sectionNamed(t) && !/[{}]/.test(t))];
  const select = h("select", { className: "list-menu", ariaLabel: "Insert a list" }, h("option", { value: "" }, "Insert a list…"),
    h("option", { value: "{{children}}" }, "All types"),
    ...tags.map((t) => h("option", { value: listOf(t) }, `${typeOf([t]).icon} ${typeOf([t]).label} only`)));
  select.onchange = () => { insertList(card, body, select.value); select.value = ""; };
  return select;
}

/** Draws the headings to fill in again. */
let showHeadings = () => {};

/** Offers the headings for the type of the card, then tells what to write under those still empty. */
function headingsField(card: CardView, body: HTMLTextAreaElement): HTMLElement {
  const box = h("div", { className: "headings" });
  showHeadings = () => {
    const now = current(card), headings = now.path === WORLD_CARD ? [] : headingsFor(tagsOf(now)), there = headingsIn(bodyOf(now));
    const missing = headings.filter((x) => !there.has(x.title.toLowerCase())), empty = headings.filter((x) => there.get(x.title.toLowerCase()));
    box.replaceChildren(...[
      missing.length > 0 && h("button", {
        type: "button", title: `Adds ${missing.map((x) => x.title).join(", ")} at the end of the text`,
        onclick: () => {
          const { text, cursor } = addHeadings(body.value, headings);
          body.value = text;
          changeBody(current(card), text);
          body.focus();
          body.setSelectionRange(cursor, cursor);
        },
      }, missing.length === headings.length ? "Insert sections" : "Insert the missing sections"),
      empty.length > 0 && h("div", { className: "hint" }, "Still empty, so not sent to the model:",
        h("ul", {}, ...empty.map((x) => h("li", {}, h("strong", {}, x.title), `: ${x.hint}`)))),
    ].filter((x) => x !== false));
  };
  showHeadings();
  return box;
}

/** The text of the card, with a "?" that explains the automatic lists. */
function textField(card: CardView, label: string): HTMLElement {
  const world = card.path === WORLD_CARD;
  const body = h("textarea", { className: "body", id: "card-text", value: bodyOf(card) });
  body.oninput = () => changeBody(current(card), body.value);
  const example = (list: string, meaning: string) => h("li", {},
    h("button", { type: "button", title: "Insert it in the text", onclick: () => insertList(card, body, list) }, list), ` ${meaning}`);
  const help = h("div", { className: "text-help", id: "text-help", hidden: !helpOpen },
    h("p", {}, `Automatic lists: write one of these in the text, or click it, and the model gets the list of the cards directly ${world ? "in the sections" : "inside this card"} instead.`),
    h("ul", {},
      example("{{children}}", "all of them, grouped by type"),
      example("{{children:location}}", "only the locations"),
      example("{{children:character}}", "only the characters, and so on with any type: item, faction, event…")),
    h("p", {}, "Each line of the list is a card's name and its short description. It stays up to date by itself, and leaves out the cards that are off. The result is below, in “Text as the model gets it”."));
  const button = h("button", {
    type: "button", className: "help", title: "How to list the cards inside", ariaLabel: "How to list the cards inside", ariaExpanded: String(helpOpen),
    onclick: () => { helpOpen = !helpOpen; help.hidden = !helpOpen; button.ariaExpanded = String(helpOpen); },
  }, "?");
  button.setAttribute("aria-controls", help.id);
  return h("div", { className: "field" },
    h("div", { className: "text-label" }, h("label", { htmlFor: body.id }, label), button),
    help, body, headingsField(card, body),
    (world || allInside(card.path).length > 0 || LIST.test(bodyOf(card))) && listMenu(card, body));
}
let helpOpen = false;

function renderEditor() {
  updateAddress();
  if (tab === "bots" && !trashOpen) return renderBotEditor();
  const card = cardAt(openPath);
  formPath = openPath;
  if (!card) {
    actions = h("div");
    banner = h("div");
    showHeadings = () => {};
    if (trashOpen) return renderTrash();
    $("editor").replaceChildren(banner, h("p", { className: "empty" },
      state.cards.length ? "Pick a card on the left." : "No card yet. Create one with a + on the left, or bring your lorebook from JanitorAI with Import JSON."));
    renderActions();
    return;
  }
  const world = card.path === WORLD_CARD, parent = parentOf(card.path), by = offBy(card.path);
  const textLabel = !world && !allInside(card.path).length && parent ? "Text sent to the model (empty: only a line in the list of the card that contains it)" : "Text sent to the model";
  const logic = h("select", { value: "" }, ...Object.entries(LOGIC_LABELS).map(([v, label]) => h("option", { value: v }, label)));
  logic.value = String(value(card, "logic") ?? "and_any");
  logic.onchange = () => change(current(card), "logic", logic.value === "and_any" ? null : logic.value);
  banner = h("div");
  actions = h("div", { className: "actions" });
  count = h("span", { className: "count" });
  rendered = h("pre");
  mentions = h("div", { className: "mentions" });
  $("editor").replaceChildren(h("div", { className: "form" },
    banner,
    h("div", { className: "card-tools" },
      h("button", { id: "write-ai", className: state.ai.ready ? "" : "dimmed", onclick: () => void attempt(() => writeWithAi(current(card))) }, "Write with AI…"),
      typeOf(tagsOf(card)).label === sectionIn(CHARACTERS)?.label && h("button", { onclick: () => void attempt(() => createBot(current(card))) }, "Make a bot from this card…"),
      enabledSwitch(card),
      h("button", { className: "remove", title: "Remove", ariaLabel: "Remove", onclick: () => void attempt(() => remove(card)) }, trashIcon())),
    isDraft(card.path) && h("p", { className: "hint" }, "Draft: exported as disabled, so it never triggers. Turn it on or change its place to publish it."),
    by && h("p", { className: "hint" }, `Off because ${nameOf(by)}, which contains it, is off. ${isEnabled(card)
      ? "It comes back on with it." : "It is also disabled itself, so it stays off when that one comes back on."}`),
    h("div", { className: "title" }, field("Name", textInput(card, "name", card.name))),
    h("div", { className: "row" },
      !world && field("Type", typeInput(card)),
      !world && field("Place in the tree", placeInput(card), "wide"),
      field("Position in the lorebook", numberInput(card, "order", "last"))),
    isListed(card) && h("div", { className: "row" },
      field(parent ? `Short description in the list of ${nameAt(parent)}` : "Short description in the world's list",
        textInput(card, "summary", "Without it, only the name is listed"), "wide"),
      field("Rank in the list", numberInput(card, "rank", "last"))),
    tagInput(card, "keys", "Keys that trigger the entry"),
    tagInput(card, "secondary", "Secondary keys"),
    field("With secondary keys, trigger only if", logic),
    textField(card, textLabel),
    actions,
    mentions,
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
    h("details", { open: LIST.test(bodyOf(card)) }, h("summary", {}, "Text as the model gets it", count), rendered),
    h("div", { className: "path" }, `world/${card.path}`, h("br"), `id: ${card.meta.id ?? "none yet, JanitorAI assigns it on upload"}`)));
  renderActions();
  renderCount();
  renderMentions();
}

/** The texts of a card where other cards can be named. */
const textsOf = (card: CardView) => `${String(value(card, "summary") ?? "")}\n\n${bodyOf(card)}`;
let mentions = h("div");

/** The cards that the open card names, and those that name it. The card of the world is everywhere, so it only counts as one that names. */
function renderMentions() {
  const card = cardAt(openPath);
  if (!card || trashOpen || tab !== "world") return;
  const find = mentionFinder(state.cards.filter((c) => c.path !== WORLD_CARD)
    .map((c) => ({ path: c.path, name: nameOf(c), keys: ((value(c, "keys") as unknown[] | null) ?? []).map(String) })), state.genericKeys);
  const row = (label: string, paths: string[]) => paths.length > 0 && h("div", {}, h("span", {}, label),
    ...paths.map((path) => h("button", { type: "button", title: `world/${path}`, onclick: () => select(path) }, `${iconOf(cardAt(path)!)} ${nameAt(path)}`)));
  const named = find(textsOf(card)).filter((path) => path !== card.path);
  const naming = card.path === WORLD_CARD ? [] : state.cards.filter((c) => c !== card && find(textsOf(c)).includes(card.path)).map((c) => c.path);
  const rows = [row("Mentions", named), row("Mentioned by", naming)].filter((r) => r !== false);
  // Drawn again only for a change, to keep the focus.
  const next = h("div", {}, ...rows);
  if (next.innerHTML !== mentions.innerHTML) mentions.replaceChildren(...rows);
}

/** Saves the open card. If its name changed, offers to change it in the other cards too. */
async function saveOpen() {
  const path = openPath, before = cardAt(path)?.name, saved = await save(), after = cardAt(saved);
  if (before !== undefined && after && after.name !== before) await offerRename(before, after.name);
}

async function offerRename(from: string, to: string) {
  const others = state.cards.map((c) => c.name).filter((n) => n !== from);
  const found = state.cards.flatMap((card) => {
    const summary = replaceName(String(value(card, "summary") ?? ""), from, to, others), body = replaceName(bodyOf(card), from, to, others);
    const places = [...summary.places, ...body.places];
    return places.length ? [{ path: card.path, places, box: h("input", { type: "checkbox", checked: true }) }] : [];
  });
  if (!found.length) return;
  const place = ({ before, after }: { before: string; after: string }) => h("p", { className: "hint" }, `…${before}`, h("del", {}, from), " ", h("ins", {}, to), `${after}…`);
  if (!await choose(`Replace “${from}” in the texts too?`, [{ label: "Replace", value: true }, { label: "Not now", value: false }],
    h("p", {}, `${countOf(found.length, "card")} still ${found.length === 1 ? "has" : "have"} the former name. The keys do not change.`),
    h("div", { className: "report" }, ...found.map(({ path, places, box }) => h("div", {},
      h("label", { className: "checkbox" }, box, `${iconOf(cardAt(path)!)} ${nameAt(path)}`),
      ...places.slice(0, 3).map(place), places.length > 3 && h("p", { className: "hint" }, `and ${places.length - 3} more`)))))) return;
  let done = 0, unsaved = 0;
  for (const { path, box } of found) {
    const card = cardAt(path);
    if (!box.checked || !card) continue;
    const summary = replaceName(String(value(card, "summary") ?? ""), from, to, others), body = replaceName(bodyOf(card), from, to, others);
    const hadDraft = drafts.has(path);
    if (summary.places.length) change(card, "summary", summary.text);
    if (body.places.length) changeBody(card, body.text);
    if (hadDraft) unsaved++; // the user did not ask to save the rest
    else await save(path);
    done++;
  }
  renderEditor();
  toast(`${to} replaces ${from} in ${countOf(done, "card")}${unsaved ? `. ${unsaved} of them had other changes, and still ${unsaved === 1 ? "has" : "have"} to be saved` : ""}`);
}
let detailsOpen = false;

// --- Bots ---

let tab: "world" | "bots" = "world";
let openBot: string | undefined;
/** Unsaved changes to bots, by file. */
const botDrafts = new Map<string, { hash: string; fields: Meta }>();
/** The bot the form was built for, and the version of its file. */
let botForm: { file: string; hash: string; image?: string } | undefined;
let showBotTokens = () => {};
/** Draws the image of the open bot again. */
let showBotImage = () => {};

const botAt = (file?: string) => state.bots.find((b) => b.file === file);
const botValue = (bot: Bot, key: string) => { const draft = botDrafts.get(bot.file)?.fields; return draft && key in draft ? draft[key] : bot.fields[key]; };
const botText = (bot: Bot, key: string) => String(botValue(bot, key) ?? "");
const botName = (bot: Bot) => botText(bot, "name").trim() || bot.name;
const greetingsOf = (bot: Bot) => ((botValue(bot, GREETINGS) as unknown[] | null) ?? []).map(String);
/** Same estimate as for the cards. */
const tokensOf = (text: string) => Math.round([...text].length / 4);

function changeBot(file: string, key: string, next: unknown) {
  const bot = botAt(file);
  if (!bot) return;
  let draft = botDrafts.get(file);
  if (!draft) botDrafts.set(file, draft = { hash: bot.hash, fields: {} });
  const saved = bot.fields[key] ?? (key === GREETINGS ? [] : "");
  if (same(saved, next) && draft.hash === bot.hash) delete draft.fields[key];
  else draft.fields[key] = next;
  if (!Object.keys(draft.fields).length) botDrafts.delete(file);
  renderBots();
  renderActions();
  showBotTokens();
}

async function saveBot(file = openBot) {
  const draft = file && botDrafts.get(file);
  if (!file || !draft) return;
  const sent = { ...draft.fields };
  if ("name" in sent && !String(sent.name).trim()) throw new Error("Give the bot a name.");
  let hash: string;
  try { ({ hash } = await api<{ hash: string }>("bot/save", { file, hash: draft.hash, fields: sent })); }
  catch (e) {
    if (e instanceof ApiError && e.status === 409) return refresh();
    throw e;
  }
  // Text typed while saving stays a draft, now on top of the saved version.
  for (const [key, value] of Object.entries(sent)) if (same(draft.fields[key], value)) delete draft.fields[key];
  draft.hash = hash;
  if (!Object.keys(draft.fields).length) botDrafts.delete(file);
  if (botForm?.file === file) botForm.hash = hash; // the form already shows what was saved
  await refresh();
}

function showTab(next: typeof tab) {
  tab = next;
  trashOpen = false;
  renderTree();
  renderBots();
  renderEditor();
}

function selectBot(file: string) {
  openBot = file;
  showTab("bots");
}

function renderBots() {
  for (const t of ["world", "bots"] as const) $(`tab-${t}`).ariaSelected = String(tab === t);
  $("tab-bots").textContent = state.bots.length ? `Bots (${state.bots.length})` : "Bots";
  $("nav-tools").hidden = $("tree").hidden = tab !== "world";
  $("bots").hidden = tab !== "bots";
  const button = (bot: Bot) => {
    const el = h("button", { className: "card", title: `bots/${bot.file}`, onclick: () => selectBot(bot.file) },
      h("span", { className: "thumb" }, bot.image !== undefined && h("img", { src: imageUrl(bot), alt: "" })),
      h("span", { className: "label" }, botName(bot)), botDrafts.has(bot.file) && h("span", { className: "mark" }, "unsaved"));
    el.setAttribute("aria-current", String(!trashOpen && bot.file === openBot));
    return el;
  };
  $("bots").replaceChildren(
    ...state.bots.map(button),
    ...state.invalidBots.map((i) => h("div", { className: "empty" }, h("span", { className: "mark error" }, "unreadable "), `bots/${i.file}: ${i.message}`)),
    h("button", { className: "new", onclick: () => void attempt(() => createBot()) }, "+ New bot"),
    h("p", { className: "hint" }, "A bot is a character you chat with. It is not part of the lorebook."));
}

/** Creates a bot, from the text of a card if given, and opens it. */
async function createBot(card?: CardView) {
  if (card && drafts.has(card.path)) return toast("Save or revert this card first");
  const name = h("input", { required: true, autofocus: true, value: card ? nameOf(card) : "" });
  await askUntilDone(card ? `Make a bot from ${nameOf(card)}` : "New bot", "Create", [
    card && h("p", {}, "Its description starts with the text of this card. The card stays in the world: the export of the bot to SillyTavern leaves it out, unless you choose otherwise. On JanitorAI, turn it off if the model should not get the same text twice."),
    field("Name", name),
  ], async () => {
    const { file } = await api<{ file: string }>("bot/create", { name: name.value, card: card?.path });
    await refresh();
    selectBot(file);
  });
}

async function removeBot(bot: Bot) {
  if (!await choose(`Remove ${botName(bot)}?`, [{ label: "Remove", value: true, className: "remove" }],
    h("p", {}, "You can restore it from the trash can, at the bottom left."))) return;
  await api("bot/remove", { file: bot.file, hash: botAt(bot.file)?.hash });
  botDrafts.delete(bot.file);
  openBot = undefined;
  await refresh();
}

async function copyText(text: string, what: string, otherwise = "") {
  try { await navigator.clipboard.writeText(text); }
  catch {
    const box = h("textarea", { value: text, rows: 10, readOnly: true, autofocus: true, onfocus: () => box.select() });
    await ask(`Copy ${what} by hand`, "Done", h("p", {}, `The browser refused access to the clipboard. Press Ctrl+C${otherwise}.`), box);
    return false;
  }
  return true;
}

function downloadFile(name: string, content: string | Uint8Array<ArrayBuffer>, type = "application/json") {
  const url = URL.createObjectURL(new Blob([content], { type }));
  h("a", { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

type Delivery = "copy" | "download";
const COPY = { label: "Copy to clipboard", value: "copy" as Delivery }, DOWNLOAD = { label: "Download", value: "download" as Delivery };
const DONE: Record<Delivery, string> = { copy: "copied", download: "downloaded" };

/** Copies or downloads an export. False if the user had to copy it by hand. */
async function deliver(how: Delivery, fileName: string, json: string): Promise<boolean> {
  if (how === "copy") return copyText(json, "the JSON", ", or export again and choose Download");
  downloadFile(fileName, json);
  return true;
}

const chainOption = () => {
  const chain = h("input", { type: "checkbox" });
  return { chain, content: [
    h("label", { className: "checkbox" }, chain, "The text of a card can trigger other cards"),
    h("p", { className: "hint" }, "Off, only the chat triggers cards. On, a card also brings the ones its text names: a card with a list can bring everything in that list, which takes more tokens."),
  ] };
};

const PRONOUNS_EXTENSION = "https://github.com/SillyTavern/SillyTavern-Pronouns";

/** What to know after an export to SillyTavern, if anything. */
async function showNotes({ notKept, pronouns }: Pick<SillyTavernResult, "notKept" | "pronouns">) {
  if (!notKept.length && !pronouns.length) return;
  await ask("Exported, with something to know", "OK",
    notKept.length > 0 && h("p", {}, "SillyTavern has no equivalent for these settings:"),
    notKept.length > 0 && messageList(notKept.map((n) => `${n.path}: ${n.message}`)),
    pronouns.length > 0 && h("p", {}, "These use the pronouns of JanitorAI, which SillyTavern does not replace by itself:"),
    pronouns.length > 0 && messageList(pronouns.map((p) => `${p.name}: ${p.macros.join(", ")}`)),
    pronouns.length > 0 && h("p", {}, "Either write the words instead, such as “she” or “her”, or install the ",
      h("a", { href: PRONOUNS_EXTENSION, target: "_blank", rel: "noopener" }, "SillyTavern-Pronouns"),
      " extension and turn on “JanitorAI: compatibility macros” in its settings. It needs SillyTavern 1.17 or later, with its Experimental Macro Engine turned on."));
}

/** The card about the same character as a bot: the one that remembers it, or else the one with its name, preferably a character. */
function ownCardOf(bot: Bot): CardView | undefined {
  const cards = state.cards.filter((c) => c.path !== WORLD_CARD), same = cards.filter((c) => sameName(c.name, bot));
  return cards.find((c) => Array.isArray(c.meta.bots) && c.meta.bots.includes(bot.file))
    ?? same.find((c) => isOfType(tagsOf(c), "character")) ?? same[0];
}
const sameName = (name: string, bot: Bot) => name.trim().toLowerCase() === botName(bot).trim().toLowerCase();

/** A copy made once, for the chats with the other bots. A card of the same name in the trash can is offered first. */
async function makeCharacter(bot: Bot) {
  if (botDrafts.has(bot.file)) return toast("Save or revert this bot first");
  const name = botName(bot), old = state.trash.find((t) => t.kind === "card" && t.path !== WORLD_CARD && sameName(t.name, bot));
  const how = !old ? "new" : await choose(`Make a character from ${name}`, [{ label: "Restore the card", value: "old" }, { label: "Make a new one", value: "new", className: "" }],
    h("p", {}, `A card named ${old.name} is in the trash can. Restore it, or make a new one from the description of the bot?`));
  if (!how) return;
  const { path } = await api<{ path: string }>("bot/card", { file: bot.file, ...(how === "old" && { trashed: old!.file }) });
  await refresh();
  select(path);
  toast(how === "old" ? `${name} is back in the world` : "Shorten it to what the others know about them, and add the keys that should bring it, such as a first name.");
}

async function exportBot(bot: Bot) {
  if (botDrafts.has(bot.file)) return toast("Save or revert this bot first");
  const lorebook = h("input", { type: "checkbox", checked: true }), { chain, content } = chainOption();
  const card = ownCardOf(bot), own = card && withoutEmptyHeadings(card.body).trim() ? card : undefined, leaveOut = h("input", { type: "checkbox", checked: true });
  const lorebookOptions = h("div", {},
    own && h("label", { className: "checkbox" }, leaveOut, "Leave out this bot's own card"),
    own && h("p", { className: "hint" }, `On, the card ${own.name} is not in this lorebook, since the bot already says who the character is. It stays in your world, with the cards inside it, and in the lists. Turn it off if other bots use this lorebook too.`),
    ...content);
  lorebook.onchange = () => { lorebookOptions.hidden = !lorebook.checked; };
  const how = await choose(`Export ${botName(bot)} to SillyTavern`, [DOWNLOAD, COPY],
    h("p", {}, "Drag the downloaded file onto the SillyTavern page, or use Import Character from File in its characters panel. The bot is then in that panel; open it to get its lorebook. Each import creates a new character."),
    h("details", {}, h("summary", {}, "Already in SillyTavern? Update it and keep its chats"),
      h("ol", {},
        h("li", {}, "Open the character there. In its panel, choose More…, then Replace / Update, then Replace with File, and pick the new file. What you changed in this character in SillyTavern is lost, not its chats."),
        h("li", {}, "In the same menu, choose Import Card Lore. Until then, the character has no lorebook.")),
      h("p", { className: "hint" }, `The lorebook is named ${state.name}, or ${state.name} for ${botName(bot)} without the bot's own card. If you change that option, the lorebook of the other name stays in the World Info of SillyTavern: delete it there if nothing else uses it.`)),
    h("p", {}, bot.image !== undefined ? "The file is the image of the bot, with the character hidden inside." : "Without an image, the file is a JSON and the character has no avatar. Add an image to get a PNG."),
    h("label", { className: "checkbox" }, lorebook, `Include the lorebook of ${state.name}`),
    lorebookOptions,
    h("p", { className: "hint" }, "If you share this file, whoever gets it can read all of it: the bot and, if you include it, the whole lorebook with its secrets."));
  if (!how) return;
  if (lorebook.checked && drafts.size) return saveFirst();
  const result = await api<BotExport>("bot/export", { file: bot.file, withLorebook: lorebook.checked, chain: chain.checked, ...(own && leaveOut.checked && { ownCard: own.path }) });
  if (!result.json) return notExported(result.errors);
  if (how === "download" && result.png) downloadFile(result.png.fileName, Uint8Array.from(atob(result.png.data), (c) => c.charCodeAt(0)), "image/png");
  else if (!await deliver(how, result.fileName, result.json)) return;
  toast(`${botName(bot)} ${DONE[how]}${lorebook.checked ? `, with ${result.count} lorebook entries` : ""}.`);
  await showNotes(result);
}

const imageUrl = (bot: Bot) => `/api/bot/image?${new URLSearchParams({ world: state.root, file: bot.file, version: bot.image ?? "" })}`;

/** Enough for an avatar, and small enough for the file to be easy to share. */
const MAX_WIDTH = 1024, MAX_HEIGHT = 1536;

/** Any image the browser can read, as a PNG in base64. */
async function toPng(file: File): Promise<string> {
  let image: ImageBitmap;
  try { image = await createImageBitmap(file); }
  catch { throw new Error(`${file.name} is not an image that can be read. Use a PNG, a JPEG or a WebP.`); }
  const scale = Math.min(1, MAX_WIDTH / image.width, MAX_HEIGHT / image.height);
  const canvas = h("canvas", { width: Math.round(image.width * scale), height: Math.round(image.height * scale) }), context = canvas.getContext("2d")!;
  context.imageSmoothingQuality = "high";
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  image.close();
  return canvas.toDataURL("image/png").split(",")[1]!;
}

async function setImage(file: string, image: File | null) {
  await api("bot/image", { file, png: image && await toPng(image) });
  await refresh();
}

/** The image of a bot, which can be dropped anywhere on its form. */
function imageField(file: string): HTMLElement {
  const input = h("input", { type: "file", accept: "image/png,image/jpeg,image/webp,image/*", hidden: true });
  input.onchange = () => void attempt(async () => {
    const chosen = input.files?.[0];
    input.value = ""; // so that the same file can be chosen again
    if (chosen) await setImage(file, chosen);
  });
  const box = h("div", { className: "avatar" });
  showBotImage = () => {
    const bot = botAt(file);
    if (!bot) return;
    if (botForm) botForm.image = bot.image;
    box.replaceChildren(
      h("button", { type: "button", title: "Choose an image", ariaLabel: "Choose an image", onclick: () => input.click() },
        bot.image !== undefined ? h("img", { src: imageUrl(bot), alt: `Image of ${botName(bot)}` }) : "Drop an image here, or click to choose one"),
      h("div", {}, h("p", { className: "hint" }, bot.image !== undefined ? "Drop another image to replace it." : "It becomes the avatar in SillyTavern. PNG, JPEG or WebP."),
        bot.image !== undefined && h("button", { type: "button", onclick: () => void attempt(async () => {
          if (await choose("Remove this image?", [{ label: "Remove", value: true, className: "remove" }], h("p", {}, "It is deleted from the world. Your original file is not touched."))) await setImage(file, null);
        }) }, "Remove image")), input);
  };
  showBotImage();
  return box;
}

const hasFiles = (e: DragEvent) => e.dataTransfer?.types.includes("Files") ?? false;

function botField(file: string, { key, label, hint, rows, start }: BotField): HTMLElement {
  const bot = botAt(file)!, id = `bot-${key}`;
  const text = h("textarea", { id, rows, value: botText(bot, key), oninput: () => changeBot(file, key, text.value) });
  const count = h("span", { className: "mark" });
  const toCopy = () => (key === PERSONA ? filledPersona(text.value) : text.value);
  const copy = h("button", { type: "button", ariaLabel: `Copy ${label}`, onclick: () => void attempt(async () => {
    if (await copyText(toCopy(), label)) toast(`${label} copied`);
  }) }, "Copy");
  const insert = start && h("button", { type: "button", onclick: () => {
    text.value = start.text;
    changeBot(file, key, text.value);
    const firstLine = start.text.split("\n")[0]!.length;
    text.focus();
    text.setSelectionRange(firstLine, firstLine);
  } }, start.button);
  counters.push(() => {
    const used = toCopy();
    count.textContent = used ? `~${tokensOf(used)} tokens` : "";
    copy.disabled = !used;
    if (insert) insert.hidden = text.value.trim() !== "";
  });
  return h("div", { className: "field" }, h("div", { className: "bot-label" }, h("label", { htmlFor: id }, label), count, insert, copy),
    text, h("p", { className: "hint" }, hint));
}
/** Update the token counts and copy buttons of the open form. */
let counters: (() => void)[] = [];

function greetingFields(file: string): HTMLElement {
  const list = h("div", { className: "field" });
  const all = () => greetingsOf(botAt(file)!);
  const draw = () => list.replaceChildren(
    ...all().map((greeting, i) => {
      const text = h("textarea", { rows: 5, value: greeting, ariaLabel: `Other first message ${i + 1}`,
        oninput: () => changeBot(file, GREETINGS, all().map((g, j) => (j === i ? text.value : g))) });
      return h("div", { className: "greeting" }, h("div", { className: "bot-label" }, h("span", { className: "name" }, `Other first message ${i + 1}`),
        h("button", { type: "button", onclick: () => void attempt(async () => { if (await copyText(text.value, "the message")) toast("Message copied"); }) }, "Copy"),
        h("button", { type: "button", onclick: () => { changeBot(file, GREETINGS, all().filter((_, j) => j !== i)); draw(); } }, "Remove")), text);
    }),
    h("div", {}, h("button", { type: "button", onclick: () => {
      changeBot(file, GREETINGS, [...all(), ""]);
      draw();
      [...list.querySelectorAll("textarea")].at(-1)?.focus();
    } }, "+ Other first message")),
    h("p", { className: "hint" }, "Alternate Greetings in SillyTavern: you pick one when a chat starts."));
  draw();
  return list;
}

function renderBotEditor() {
  const bot = botAt(openBot);
  counters = [];
  showBotTokens = showBotImage = () => {};
  banner = h("div");
  botForm = bot && { file: bot.file, hash: bot.hash, image: bot.image };
  if (!bot) {
    actions = h("div");
    $("editor").replaceChildren(banner, h("p", { className: "empty" },
      state.bots.length ? "Pick a bot on the left." : "No bot yet. Create one with New bot, or from a character card of the world."));
    return renderActions();
  }
  const { file } = bot, own = ownCardOf(bot);
  actions = h("div", { className: "actions" });
  const name = h("input", { value: botText(bot, "name"), oninput: () => changeBot(file, "name", name.value) });
  const total = h("p", { className: "hint" });
  const fields = (group: BotField["group"]) => BOT_FIELDS.filter((f) => f.group === group).map((f) => botField(file, f));
  $("editor").replaceChildren(h("div", { className: "form" },
    banner,
    h("div", { className: "card-tools" },
      own ? h("button", { onclick: () => select(own.path) }, "Open its card")
        : h("button", { onclick: () => void attempt(() => makeCharacter(botAt(file) ?? bot)) }, "Make a character from this bot…"),
      h("button", { onclick: () => void attempt(() => exportBot(botAt(file) ?? bot)) }, "Export to SillyTavern…"),
      h("button", { className: "remove", title: "Remove", ariaLabel: "Remove", onclick: () => void attempt(() => removeBot(bot)) }, trashIcon())),
    h("div", { className: "title" }, field("Name", name)),
    imageField(file),
    total, ...fields("main"), greetingFields(file), actions,
    h("details", { open: BOT_FIELDS.some((f) => f.group === "more" && botText(bot, f.key)) }, h("summary", {}, "More fields"), h("div", { className: "form" }, ...fields("more"))),
    h("div", { className: "path" }, `bots/${file}`)));
  showBotTokens = () => {
    const now = botAt(file);
    if (!now) return;
    for (const update of counters) update();
    const always = ["name", ...BOT_FIELDS.filter((f) => f.always).map((f) => f.key)].reduce((sum, key) => sum + tokensOf(botText(now, key)), 0);
    total.textContent = `~${always} tokens sent with every message: the name, description, personality, scenario and note. The first message and the examples are part of the chat, and leave it when it gets long.`;
  };
  showBotTokens();
  renderActions();
}

function renderBotActions() {
  const bot = botAt(openBot), draft = openBot ? botDrafts.get(openBot) : undefined;
  const conflict = draft && draft.hash !== bot?.hash;
  const discard = () => { botDrafts.delete(openBot!); renderBots(); renderEditor(); };
  banner.className = conflict ? "banner" : "";
  banner.replaceChildren(...(!conflict ? [] : bot ? [
    h("p", {}, "This bot changed on disk while you were editing it."),
    h("button", { onclick: discard }, "Load the disk version"),
    h("button", { onclick: () => { draft.hash = bot.hash; renderEditor(); } }, "Keep my changes"),
  ] : [
    h("p", {}, "This bot was moved or deleted on disk. Your unsaved text:"),
    h("button", { onclick: discard }, "Discard it"),
    h("pre", {}, Object.values(draft.fields).flat().join("\n\n")),
  ]));
  if (!bot) return;
  actions.replaceChildren(
    h("button", { className: "primary", disabled: !draft || Boolean(conflict), title: "Ctrl+S", onclick: () => void attempt(() => saveBot()) }, "Save"),
    h("button", { disabled: !draft, onclick: discard }, "Revert"));
}

// --- Trash can ---

function showTrash() {
  openPath = openBot = undefined;
  trashOpen = true;
  renderTree();
  renderBots();
  renderEditor();
  schedulePreview();
}

function renderTrash() {
  const origin = ({ path, kind }: Trashed) => {
    if (kind === "bot") return "bot";
    if (kind === "text") return "a version of its text that you did not keep during an import";
    const parent = parentOf(path);
    const parentName = parent && (cardAt(parent) ? nameAt(parent) : state.trash.find((t) => t.path === parent)?.name ?? nameAt(parent));
    return path === WORLD_CARD ? "world" : parentName ? `from ${parentName}` : isDraft(path) ? "draft"
      : topOf(path).startsWith("_") || !topOf(path) ? "card" : `from ${sectionType(topOf(path)).label}`;
  };
  const date = (time: number) => new Date(time).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  $("editor").replaceChildren(h("div", { className: "form" },
    h("div", { className: "trash-head" }, h("h2", {}, "Trash can"),
      h("button", { className: "remove", disabled: !state.trash.length, onclick: () => void attempt(empty) }, "Empty trash can")),
    h("p", { className: "hint" }, "What is in the trash can is never exported."),
    h("div", {}, ...state.trash.map((t) => h("div", { className: "trashed" },
      h("div", {}, t.name, h("small", {}, `${origin(t)}${t.inside ? `, with ${countOf(t.inside, "card")} inside` : ""}, removed ${date(t.removedAt)}`)),
      t.kind !== "text" && h("button", { ariaLabel: `Restore ${t.name}`, onclick: () => void attempt(() => restore(t)) }, "Restore"))),
      !state.trash.length && h("p", { className: "empty" }, "The trash can is empty."))));
}

async function restore(item: Trashed) {
  if (item.kind === "bot") {
    await api("bot/restore", { file: item.file });
    await refresh();
    return toast(`${item.name} is back in the bots`);
  }
  const { path } = await api<{ path: string }>("restore", { file: item.file, withInside: true });
  reveal(path);
  await refresh();
  toast(path === item.path ? `${item.name} is back where it was${item.inside ? `, with ${countOf(item.inside, "card")} inside` : ""}`
    : `${item.name} is in ${isDraft(path) ? "the drafts" : "the inbox"}: ${parentOf(item.path) && !cardAt(parentOf(item.path)) ? "the card that contained it is gone" : "its place is taken"}`);
}

async function empty() {
  if (!await choose("Empty the trash can?", [{ label: "Delete for good", value: true, className: "remove" }],
    h("p", {}, `${countOf(state.trash.length, "item")} will be deleted from your computer. This cannot be undone.`))) return;
  await api("empty-trash", {});
  await refresh();
}

/** Save buttons, and the warning shown when the file changed under a draft. */
function renderActions() {
  if (tab === "bots") return renderBotActions();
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
    h("button", { className: "primary", disabled: !draft || Boolean(conflict), title: "Ctrl+S", onclick: () => void attempt(saveOpen) }, "Save"),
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
        ? h("button", { type: "button", className: "link", onclick: () => { onOpen(); select(card.path); } }, nameOf(card)) : p.path),
      p.goneId !== undefined && goneButtons(p.goneId, onOpen));
  });
}

/** What to do about a card that is gone: it was meant, or put it back if it is in the trash can. */
function goneButtons(id: string, onClick: () => void): HTMLElement {
  const trashed = state.trash.find((t) => t.kind === "card" && t.id === id);
  return h("div", { className: "row" },
    h("button", { type: "button", onclick: () => { onClick(); void attempt(async () => {
      await api("gone/accept", { id });
      await refresh();
      toast("Noted. If JanitorAI still has this entry, it goes away the next time you paste an export there.");
    }); } }, "Yes, I deleted it"),
    trashed && h("button", { type: "button", onclick: () => { onClick(); void attempt(() => restore(trashed)); } }, "Restore the card"));
}

// --- Header ---

const EXPORTS = [
  { label: "JanitorAI", note: "Lorebook JSON, to paste there", action: () => exportToJanitor() },
  { label: "SillyTavern", note: "World Info file, to import there", action: () => exportToSillyTavern() },
];

const notExported = (errors: BuildResult["errors"]) =>
  toast(`Not exported, ${countOf(errors.length, "error")} to fix: ${errors.map((e) => `${e.path}: ${e.message}`).join("; ")}`);
const saveFirst = () => toast(`Save or revert first: ${[...drafts.keys()].join(", ")}`);

async function exportToSillyTavern(): Promise<void> {
  if (drafts.size) return saveFirst();
  const { chain, content } = chainOption();
  const how = await choose("Export to SillyTavern", [DOWNLOAD, COPY],
    h("ol", {},
      h("li", {}, "In SillyTavern, click the book icon at the top, Worlds/Lorebooks. Not the characters panel, which is for bots."),
      h("li", {}, "Click Import World Info and choose ", h("strong", {}, sillyTavernFile(state.name)), ". It needs this file: a copy cannot be pasted there."),
      h("li", {}, "Add the world to Active World(s) for all chats, or link it to a character.")),
    ...content);
  if (!how) return;
  const result = await api<SillyTavernResult>("build/sillytavern", { chain: chain.checked });
  if (!result.json) return notExported(result.errors);
  if (!await deliver(how, result.fileName, result.json)) return;
  toast(`${result.count} entries ${DONE[how]}${result.disabled ? `, ${result.disabled} of them disabled` : ""} (~${result.tokens} tokens).`);
  await showNotes(result);
}

async function exportToJanitor(): Promise<void> {
  if (drafts.size) return saveFirst();
  const how = await choose("Export to JanitorAI", [COPY, DOWNLOAD],
    h("p", {}, "In JanitorAI, open the lorebook, switch to its <> view and paste the JSON over what is there. Then save. This format is not for SillyTavern, which would show an empty world."));
  if (how) await buildForJanitor(how);
}

async function buildForJanitor(how: Delivery, acceptIds = false): Promise<void> {
  const result = await api<BuildResult>("build", { acceptIds });
  if (result.errors.length) {
    notExported(result.errors);
  } else if (result.idErrors.length) {
    const accepted = await ask("Some ids changed or are gone", "Accept and export",
      h("p", {}, "JanitorAI recognizes entries by their id. Accept only if you meant to delete or replace these:"),
      messageList(result.idErrors.map((p) => (p.path ? `${p.path}: ${p.message}` : p.message))));
    if (accepted) await buildForJanitor(how, true);
  } else if (result.json) {
    if (!await deliver(how, janitorFile(state.name), result.json)) return;
    const waiting = result.withoutId.length
      ? ` ${result.withoutId.length} without an id: once this is saved on JanitorAI, copy its JSON from there and import it here.` : "";
    toast(`${result.count} entries ${DONE[how]}${result.disabled ? `, ${result.disabled} of them disabled` : ""} (~${result.tokens} tokens).${waiting}`);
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
    // From the top of the tree, so that each card finds the one that contained it.
    const chosen = boxes.filter(({ box }) => box.checked).map(({ t }) => t).sort((a, b) => ancestorsOf(a.path).length - ancestorsOf(b.path).length);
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

const newCardTitle = (to: string) => to === CHARACTERS ? "New character" : to === DRAFTS ? "New draft" : `New card in ${placeName(to)}`;

/** Opens a card that was just created. */
async function open(created: Promise<{ path: string }>) {
  openPath = (await created).path;
  trashOpen = false;
  reveal(openPath);
  await refresh();
}

/** Asks for a name, and inside a card for a type, then creates the card in `to`: a card, a section or the drafts. */
async function createNew(to: string) {
  const name = h("input", { required: true, autofocus: true });
  const types = !isCardPath(to) ? [] : [...SECTIONS, ...state.sections.filter((dir) => !sectionIn(dir)).map((dir) => ({ dir, tag: sectionType(dir).label, icon: sectionType(dir).icon }))]
    .map((s) => ({ ...s, radio: h("input", { type: "radio", name: "type", value: s.dir, required: true }) }));
  if (!await ask(newCardTitle(to), "Create", field("Name", name),
    types.length > 0 && h("fieldset", { className: "types" }, h("legend", {}, "Type"),
      ...types.map((t) => h("label", {}, t.radio, `${t.icon} ${typeName(t.tag)}`))))) return;
  const type = types.find((t) => t.radio.checked)?.dir;
  await open(api("create", { name: name.value, to, type } satisfies NewCard));
}

const createMissing = (path: string) => open(api("create/missing", { path }));

async function createWorldCard() {
  const name = h("input", { required: true, autofocus: true, value: state.name });
  if (await ask("Describe the world", "Create", field("Name", name))) await open(api("create/world", { name: name.value }));
}

// --- Worlds ---

const openInPage = (root: string) => location.assign(`/?world=${encodeURIComponent(root)}`);
const editedOn = (w: WorldInfo) => `edited ${new Date(w.lastEdited).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}`;

/** A dialog that stays open, with its error, until the action works or the user cancels. */
async function askUntilDone(title: string, confirm: string, content: Child[], action: () => Promise<void>, className?: string) {
  const error = h("p", { className: "form-error", role: "alert" });
  while (await choose(title, [{ label: confirm, value: true, ...(className && { className }) }], ...content, error)) {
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

async function openDemo() {
  openInPage((await api<{ root: string }>("world/demo", {})).root);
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

/** A public repo of GitHub can have several worlds: then one is chosen. */
async function getWorld() {
  const link = h("input", { required: true, autofocus: true, spellcheck: false, placeholder: "https://github.com/name/repo" });
  await askUntilDone("Get a world from a link", "Get it", [
    h("p", {}, "Paste the address of a world that someone published on GitHub. You get your own copy, in a new folder, and need no account."),
    field("Address of the repo", link),
    h("p", { className: "hint" }, "Your copy does not follow the changes of its author. To get them, get the world again: it goes to another folder."),
  ], async () => {
    toast("Getting the world…");
    const got = await api<Downloaded>("world/download", { link: link.value });
    if ("root" in got) return openInPage(got.root);
    let chosen: string | undefined;
    await ask("Which world?", "Cancel", h("p", {}, "This repo has several worlds:"),
      h("div", { className: "report" }, ...got.worlds.map((w) => h("button", { type: "button", className: "recent", onclick: () => { chosen = w.folder; dismiss(); } }, w.name, h("small", {}, w.folder || "at the top of the repo")))));
    if (chosen === undefined) return;
    const one = await api<Downloaded>("world/download", { link: link.value, folder: chosen });
    if ("root" in one) openInPage(one.root);
  });
}

/** A list of languages where another one can be typed. `value` is empty for Auto. */
function languageInput(label: string, now = "") {
  const OTHER = "other…", known = LANGUAGES.includes(now) || !now ? LANGUAGES : [now, ...LANGUAGES];
  const list = h("select", {}, h("option", { value: "" }, "Auto"), ...known.map((l) => h("option", { value: l }, l)), h("option", { value: OTHER }, "Other…"));
  const typed = h("input", { placeholder: "Its name, such as Swedish", ariaLabel: "Other language", hidden: true });
  list.value = now;
  list.onchange = () => {
    typed.hidden = list.value !== OTHER;
    typed.required = !typed.hidden;
    if (!typed.hidden) typed.focus();
  };
  return {
    element: h("div", { className: "field" }, field(label, list), typed),
    value: () => (list.value === OTHER ? typed.value.trim() : list.value),
    disable: (off: boolean) => { list.disabled = typed.disabled = off; },
  };
}

async function worldSettings() {
  const name = h("input", { required: true, value: state.name });
  const limit = h("input", { type: "number", min: "1", value: String(state.ownMaxTokens ?? ""), placeholder: `${state.defaultMaxTokens}, the limit of Settings` });
  const repo = h("input", { value: state.git.ownRepo, spellcheck: false, placeholder: state.git.ownRepo ? "" : state.git.repo || "https://github.com/name/repo" });
  const generic = h("textarea", { rows: 3, value: state.genericKeys.join(", ") });
  const language = languageInput("Language AI writes in", state.language);
  await askUntilDone("World settings", "Save", [
    field("World name (its World card keeps its own name)", name),
    field("Limit for a card, in tokens. Empty: the one of Settings", limit),
    field("Words too common to be a key, separated by commas", generic),
    h("div", { className: "field" }, language.element, h("p", { className: "hint" }, "Choose the one you chat in: the keys only work in that language. Auto follows the text of the card, or else what you ask, then the world.")),
    state.ai.canSetUp && field("Its own git repo, to publish it alone. Empty: the one of Settings", repo),
  ], async () => {
    const genericKeys = [...new Set(generic.value.split(",").map((k) => k.trim()).filter(Boolean))];
    if (state.ai.canSetUp) await api("publish/repo", { repo: repo.value });
    await api("settings", { name: name.value, maxTokens: limit.value === "" ? null : limit.valueAsNumber, genericKeys, language: language.value() });
    await refresh();
  });
}

/** Asks what to do with unsaved cards, which a copy of the world would not contain. False if the user cancels. */
async function settleUnsaved(without: string, why = "A backup is a copy of what is saved. These changes are not:"): Promise<boolean> {
  if (!drafts.size && !botDrafts.size) return true;
  const unsaved = () => [...[...drafts.keys()].map(nameAt), ...[...botDrafts.keys()].map((f) => { const bot = botAt(f); return bot ? botName(bot) : f; })];
  const answer = await choose("Some changes are not saved", [{ label: "Save them first", value: "save" }, { label: without, value: "skip" }],
    h("p", {}, why), messageList(unsaved()));
  if (answer === "save") {
    for (const path of [...drafts.keys()]) await save(path);
    for (const file of [...botDrafts.keys()]) await saveBot(file);
    if (drafts.size || botDrafts.size) throw new Error(`Nothing was done, this could not be saved: ${unsaved().join(", ")}`);
  }
  return answer !== undefined;
}

async function backUpWorld() {
  if (!await settleUnsaved("Back up without them")) return;
  const { folder } = await api<{ folder: string }>("backup", {});
  await ask("Backup done", "OK",
    h("p", {}, "The whole world was copied, with its bots, its settings and its trash can. The copy is in:"), h("div", { className: "path" }, folder),
    h("p", {}, "To go back to it, use Restore backup… in the menu."));
}

async function restoreWorld() {
  const backups = await api<Backup[]>("backups", {});
  const date = (b: Backup) => new Date(b.madeAt).toLocaleString(undefined, { dateStyle: "full", timeStyle: "medium" });
  let chosen: Backup | undefined;
  await ask("Restore a backup", "Close",
    h("p", {}, backups.length ? "Choose the version to go back to:" : "No backup yet. Make one with Back up world, in the menu."),
    h("div", { className: "report" }, ...backups.map((b) => h("button", { type: "button", className: "recent", onclick: () => { chosen = b; dismiss(); } },
      date(b), h("small", {}, countOf(b.cards, "card"))))));
  if (!chosen || !await settleUnsaved("Lose these changes")) return;
  if (!await ask("Restore this backup?", "Restore",
    h("p", {}, `The world and its bots go back to how they were on ${date(chosen)}, with ${countOf(chosen.cards, "card")}. The world as it is now is backed up first, so you can come back to it. JanitorAI does not change until you paste a new export there.`))) return;
  const { folder } = await api<{ folder: string }>("backup/restore", { name: chosen.name });
  drafts.clear();
  botDrafts.clear();
  openPath = openBot = undefined;
  trashOpen = false;
  const { backup } = await api<State>("state?opening"); // converts a copy made by an earlier version
  await refresh();
  renderEditor();
  await ask("Backup restored", "OK", h("p", {}, "The world as it was just before is in:"), h("div", { className: "path" }, folder),
    backup !== undefined && h("p", {}, "This backup came from an earlier version of Lore Builder, so its cards were converted. The backup itself did not change."));
}

/** Stops following the changes made on disk. */
let stopWatching = () => {};

async function deleteWorld() {
  const name = h("input", { required: true, autocomplete: "off", autofocus: true }), unsaved = drafts.size + botDrafts.size;
  await askUntilDone(`Delete ${state.name}?`, "Delete", [
    h("p", {}, `This removes the world from Lore Builder, with its ${countOf(state.cards.length, "card")}, its bots, its trash can and its backups. JanitorAI and SillyTavern do not change.`),
    h("p", {}, "Its files are not erased: they go to a “Deleted worlds” folder next to it, and Deleted worlds…, in the menu, brings the world back."),
    unsaved > 0 && h("p", {}, "The changes you have not saved are lost."),
    field(`To confirm, type its name: ${state.name}`, name),
  ], async () => {
    const { folder, leftovers } = await api<{ folder: string; leftovers: boolean }>("world/delete", { name: name.value });
    stopWatching();
    drafts.clear();
    botDrafts.clear();
    await ask("World deleted", "OK",
      h("p", {}, "Its files are now in this folder. To erase them for good and free the space, delete it yourself:"), h("div", { className: "path" }, folder),
      leftovers && h("p", {}, "The former folder had other files, which were not touched:"), leftovers && h("div", { className: "path" }, state.root));
    location.assign("/");
  }, "remove");
}

async function deletedWorlds() {
  const { deleted } = await api<Home>("home");
  let chosen: Home["deleted"][number] | undefined;
  await ask("Deleted worlds", "Close",
    h("p", {}, deleted.length ? "Choose the one to bring back:" : "There is none."),
    h("div", { className: "report" }, ...deleted.map((d) => h("button", { type: "button", className: "recent", onclick: () => { chosen = d; dismiss(); } },
      d.name, h("small", {}, d.folder)))));
  if (!chosen) return;
  const { root } = await api<{ root: string }>("world/restore", { folder: chosen.folder });
  openInPage(root);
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

function renderMenu({ recent, deleted }: Pick<Home, "recent" | "deleted">) {
  const item = (label: string, action: () => unknown, note = "") => h("button", {
    onclick: () => { $("menu").hidePopover(); void attempt(async () => { await action(); }); },
  }, h("span", {}, label), note && h("span", { className: "mark" }, note));
  const others = recent.filter((w) => w.root !== state.root);
  const publishItem = item("Publish…", publishWorld);
  publishItem.classList.toggle("dimmed", !state.git.repo || !state.ai.canSetUp);
  $("menu").replaceChildren(
    item("New world…", newWorld), item("Open world…", openWorld), item("Explore the demo world", openDemo), item("Get a world from a link…", getWorld), item("Settings…", () => openSettings()),
    ...(!worldOpen() ? [] : [
      h("h3", {}, state.name),
      item("Check world", checkWorld, problemSummary()), item("World settings…", worldSettings), item("Back up world", backUpWorld), item("Restore backup…", restoreWorld),
      publishItem,
      item("Delete world…", deleteWorld),
      item("Import JSON…", importWorld),
    ]),
    ...(!others.length ? [] : [h("h3", {}, "Recent worlds"), ...others.map((w) => {
      const button = item(w.name, () => openInPage(w.root));
      button.title = w.root;
      return button;
    })]),
    ...(!deleted.length ? [] : [h("h3", {}, "Deleted"), item("Deleted worlds…", deletedWorlds, String(deleted.length))]));
}
$("menu").addEventListener("beforetoggle", (e) => {
  if ((e as ToggleEvent).newState !== "open") return;
  renderMenu({ recent: [], deleted: [] });
  void attempt(async () => renderMenu(await api<Home>("home")));
});

const worldOpen = () => state.root !== "";

async function showHome() {
  document.body.classList.add("no-world");
  document.title = "Lore Builder";
  const { recent, deleted } = await api<Home>("home");
  $("home").replaceChildren(
    h("h2", {}, "Lore Builder"),
    h("p", {}, "Write your lorebook card by card, for JanitorAI or SillyTavern. Your worlds stay in folders on your computer."),
    h("button", { className: "primary big", onclick: () => void attempt(newWorld) }, "Create new world"),
    h("button", { className: "big", onclick: () => void attempt(openWorld) }, "Open existing world"),
    h("button", { className: "big", onclick: () => void attempt(getWorld) }, "Get a world from a link",
      h("small", {}, "One that someone published on GitHub.")),
    h("button", { className: "big", onclick: () => void attempt(openDemo) }, "Explore the demo world",
      h("small", {}, "A small finished world. You get your own copy, so try anything.")),
    ...(recent.length ? [h("h3", {}, "Recent worlds")] : []),
    ...recent.map((w) => h("button", { className: "recent", onclick: () => openInPage(w.root) }, w.name,
      h("small", {}, `${editedOn(w)} · ${w.root}`))),
    ...(deleted.length ? [h("button", { onclick: () => void attempt(deletedWorlds) }, `Deleted worlds (${deleted.length})…`)] : []));
  $("home").hidden = false;
}

// --- Publishing with git ---

const CHANGE_LABELS: Record<Change["kind"], string> = { added: "new", changed: "changed", removed: "removed" };
/** What a file of the world is called in the page. */
function fileLabel(path: string): string {
  if (path === "world.yaml") return "World settings";
  const card = cardAt(path.replace(/^world\//, "")), bot = botAt(path.replace(/^bots\/(.*)\.(yaml|png)$/, "$1.yaml"));
  if (path.startsWith("world/") && card) return `${iconOf(card)} ${nameOf(card)}`;
  return bot && path.startsWith("bots/") ? `${botName(bot)} (${path.endsWith(".png") ? "image of the bot" : "bot"})` : path;
}

async function publishWorld() {
  if (!state.ai.canSetUp) return void await ask("Publish", "OK", h("p", {}, "A world can only be published from the computer that runs Lore Builder."));
  if (!state.git.repo) {
    const where = await choose("Publish", [{ label: "Choose a repo", value: "settings" }, { label: "One only for this world", value: "world" }, { label: "Not now", value: "" }],
      h("p", {}, "Send this world to a git repo, for example on GitHub, to keep a copy elsewhere or to share it."),
      h("p", {}, "This is for those who know git a little: it must be installed on this computer, and you create the repo yourself."));
    if (where === "settings") await openSettings("Git");
    if (where === "world") await worldSettings();
    return;
  }
  if (!await settleUnsaved("Go on without them", "Only what is saved is published. These changes are not:")) return;

  let options: PublishOptions = {}, plan: PublishPlan | undefined, looks = 0;
  const error = h("p", { className: "form-error", role: "alert" }), body = h("div", { className: "publish" });
  const note = h("input", { placeholder: `Update ${state.name}` });
  const submit = () => $("dialog").querySelector<HTMLButtonElement>("button.push")!;
  const list = (title: string, changes: Change[]) => changes.length > 0 && h("details", { open: true }, h("summary", {}, `${title}: ${countOf(changes.length, "file")}`),
    h("ul", {}, ...changes.map((c) => h("li", { title: c.path }, fileLabel(c.path), " ", h("span", { className: "mark" }, CHANGE_LABELS[c.kind])))));
  const look = async (next: PublishOptions = {}) => {
    const turn = ++looks;
    options = { ...options, ...next };
    plan = undefined;
    submit().disabled = true;
    for (const el of body.querySelectorAll("input")) el.disabled = true;
    if (!body.childElementCount) body.replaceChildren(h("p", {}, "Looking at the repo…"));
    try {
      const found = await api<PublishPlan>("publish/plan", options);
      if (turn === looks && body.isConnected) show(found);
    } catch (e) {
      if (turn !== looks || !body.isConnected) return;
      error.textContent = (e as Error).message;
      body.replaceChildren(h("div", { className: "path" }, state.git.repo), h("button", { type: "button", onclick: () => { error.textContent = ""; body.replaceChildren(); void look({ folder: undefined }); } }, "Try again"));
    }
  };
  const tick = (label: string, checked: boolean, onchange: (on: boolean) => void) => {
    const box = h("input", { type: "checkbox", checked });
    box.onchange = () => onchange(box.checked);
    return h("label", { className: "checkbox" }, box, label);
  };
  const show = (found: PublishPlan) => {
    plan = found;
    const { repo, web, folder, isNew, visibility, author, conflicts, outgoing, incoming, replaces } = found;
    const folderInput = h("input", { value: folder, spellcheck: false });
    folderInput.onchange = () => { error.textContent = ""; void look({ folder: folderInput.value }); };
    let accepted = !replaces;
    const button = submit(), ready = () => { button.disabled = !accepted || conflicts.length > 0 || (!outgoing.length && !incoming.length && !isNew); };
    button.textContent = replaces ? "Replace it" : !outgoing.length && incoming.length ? "Get the changes" : "Publish";
    const icon = visibility === "public" ? "🌍 Public" : visibility === "private" ? "🔒 Private" : "❔ Public or private: check it on its site";
    const nothing = !outgoing.length && !incoming.length && !conflicts.length;
    body.replaceChildren(h("div", {},
      h("p", {}, h("strong", {}, icon), ` · ${repo}`, web !== undefined && " ", web !== undefined && h("a", { href: web, target: "_blank", rel: "noreferrer" }, "Open")),
      visibility === "public" && h("p", { className: "banner" }, "Anyone can read what you publish here. What was published once stays in the history of the repo, even if you remove it later."),
      folder !== "" && (isNew ? field("Folder in the repo", folderInput) : h("p", { className: "hint" }, `In the folder ${folder}`)),
      replaces && h("div", { className: "banner" }, h("p", {}, `The repo already has a world ${folder ? `in the folder ${folder}` : "there"}, which was not published from here. Publishing replaces it with this one. The former one stays in the history of the repo.`),
        tick("Replace it", false, (on) => { accepted = on; ready(); })),
      (found.botCount > 0 || found.draftCount > 0) && h("div", { className: "row" },
        found.botCount > 0 && tick(`With the bots (${found.botCount})`, found.bots, (on) => void look({ bots: on })),
        found.draftCount > 0 && tick(`With the drafts (${found.draftCount})`, found.drafts, (on) => void look({ drafts: on }))),
      conflicts.length > 0 && h("div", { className: "banner" },
        h("p", {}, "These files changed both here and in the repo, and cannot be put together. Nothing was sent, and nothing changes here:"),
        messageList(conflicts.map(fileLabel)),
        h("p", {}, "Make the same change on one side, or send yours: the version of the repo then stays only in its history."),
        h("button", { type: "button", onclick: () => void look({ keepMine: true }) }, "Take mine for these files")),
      nothing && h("p", {}, "Everything is already there."),
      list("Goes to the repo", outgoing), list("Comes from the repo, changed there since", incoming),
      incoming.length > 0 && h("p", { className: "hint" }, "Your world is backed up before it changes."),
      outgoing.length > 0 && field("What changed, for the history (optional)", note),
      h("p", { className: "hint" }, `Signed ${author}${visibility === "private" ? "" : ", which readers of the repo can see"}. Not sent: the trash can, the backups and the exports${!found.bots && found.botCount ? ", nor the bots" : ""}${!found.drafts && found.draftCount ? ", nor the drafts" : ""}.`)));
    ready();
  };
  for (;;) {
    const answer = choose(`Publish ${state.name}`, [{ label: "Publish", value: true }], body, error);
    void look();
    if (!await answer) return void looks++;
    const sent = plan;
    if (!sent) continue;
    toast("Publishing…");
    try {
      const { folder, bots, drafts } = sent;
      const done = await api<PublishResult>("publish", { options: { ...(folder && { folder }), bots, drafts, ...(options.keepMine && { keepMine: true }) }, id: sent.id, note: note.value });
      if (done.received) { await refresh(); renderEditor(); }
      return toast([done.sent && `${countOf(done.sent, "file")} sent`, done.received && `${countOf(done.received, "file")} received`].filter(Boolean).join(", ") || "Everything is already there");
    } catch (e) { error.textContent = e instanceof TypeError ? "Lore Builder does not answer. Is it still running?" : (e as Error).message; }
  }
}

// --- Writing with AI ---

/** Asks for a text, shows it next to the current one, and puts it in the form if the user takes it. Nothing is saved. */
async function writeWithAi(card: CardView) {
  if (!state.ai.ready) {
    const about = h("p", {}, "Describe your idea in one sentence, and AI drafts the card for you. It needs an API key from an AI provider, or a model on your own computer.");
    if (!state.ai.canSetUp) return void await ask("Write with AI", "OK", about, h("p", {}, "Set it up on the computer that runs Lore Builder: in the menu at the top left, Settings, then AI."));
    if (await choose("Write with AI", [{ label: "Set up AI", value: true }, { label: "Not now", value: false }], about)) await openSettings("AI");
    return;
  }
  const { path } = card, text = bodyOf(card), isEmpty = !withoutEmptyHeadings(text).trim();
  // As with "Insert sections": those of its type that it does not have yet are written too.
  const hasSections = path !== WORLD_CARD && headingsToFill(text, tagsOf(card)).length > 0, toSort = hasSections && beforeHeadings(text) !== "";
  const organize = h("input", { type: "checkbox", checked: hasSections }), language = languageInput("Language", state.language);
  const draft = drafts.get(path), edit = draft && { fields: draft.fields, body: draft.body };
  let idea: HTMLTextAreaElement | undefined;
  const contextNow = () => api<AiContext>("ai/context", { path, edit, idea: idea?.value, sections: organize.checked });
  const context = await contextNow();
  dismiss();

  const dialog = $<HTMLDialogElement>("dialog"), error = h("p", { className: "form-error", role: "alert" });
  const box = h("textarea", { rows: 2, required: !toSort, autofocus: true, value: isEmpty ? String(value(card, "summary") ?? "") : "",
    placeholder: isEmpty ? "A retired smuggler who now teaches children to swim" : toSort ? "Optional: shorter, and give them a secret" : "Shorter, and give them a secret" });
  const sent = h("pre", {}, context.text), sentSize = h("summary"), showSent = ({ names, mentioned, text: all, tokens }: AiContext) => {
    sent.textContent = all;
    sentSize.textContent = `Sent to your AI provider: what you write above, ${mentioned.length ? "" : "and "}${listed(names)}${mentioned.length ? `, and a few words on ${listed(mentioned)}` : ""} (~${tokens} tokens)`;
  };
  showSent(context);
  idea = box;
  // A card that the request names goes along too.
  let ideaTimer = 0;
  box.oninput = () => {
    clearTimeout(ideaTimer);
    ideaTimer = window.setTimeout(() => void attempt(async () => { if (box.isConnected) showSent(await contextNow()); }), 400);
  };
  organize.onchange = () => {
    box.required = !(toSort && organize.checked); // sorting the text is a request by itself
    if (toSort) box.placeholder = `${box.required ? "S" : "Optional: s"}horter, and give them a secret`;
    void attempt(async () => showSent(await contextNow()));
  };
  const suggestion = h("textarea", { id: "suggestion", rows: 12 }), size = h("span", { className: "mark" }), note = h("p", { className: "hint" });
  const countSize = () => { size.textContent = `~${tokensOf(suggestion.value)} tokens${tokensOf(suggestion.value) > state.maxTokens ? `, over the limit of ${state.maxTokens}` : ""}`; };
  suggestion.oninput = countSize;
  const versions = h("div", { className: "versions", hidden: true },
    h("div", { className: "version" }, h("div", { className: "bot-label" }, h("span", { className: "name" }, "Now")), h("pre", {}, text.trim() || "(empty)")),
    h("div", { className: "version" }, h("div", { className: "bot-label" }, h("label", { htmlFor: suggestion.id }, "Suggestion, which you can edit"), size), suggestion));
  const write = h("button", { className: "primary push" }, "Write"), use = h("button", { type: "button", className: "primary push", hidden: true }, "Use this");
  const cancel = h("button", { type: "button" }, "Cancel");
  // What goes with the text. Only what is ticked is taken, and it stays there for another try.
  const extras = h("fieldset", { className: "extras", hidden: true });
  const ticked = (kind: string) => [...extras.querySelectorAll<HTMLInputElement>(`input[name=${kind}]:checked`)];
  const extra = (kind: string, text: string, warning?: string) => h("label", { className: "checkbox" }, h("input", { type: "checkbox", name: kind, value: text }), text,
    warning && h("span", { className: "warning" }, `⚠ ${warning}`));
  const showExtras = ({ summary, keys }: Suggestion) => {
    const kept = (kind: string) => ticked(kind).map((input) => input.parentElement!), oldSummary = kept("summary"), oldKeys = kept("key");
    const had = new Set(ticked("key").map((input) => input.value.toLowerCase()));
    const summaries = oldSummary.length ? oldSummary : summary && isListed(current(card)) ? [extra("summary", summary)] : [];
    const words = [...oldKeys, ...keys.filter((k) => !had.has(k.key.toLowerCase())).map((k) => extra("key", k.key, k.warning))], now = value(current(card), "summary");
    extras.replaceChildren(h("legend", {}, "Tick what you also want"),
      ...(summaries.length ? [h("div", {}, h("span", { className: "name" }, "Short description"), ...summaries, now ? h("p", { className: "hint" }, `It replaces: ${String(now)}`) : "")] : []),
      ...(words.length ? [h("div", {}, h("span", { className: "name" }, "New keys, added to those of the card"), ...words)] : []));
    extras.hidden = !summaries.length && !words.length;
  };
  let running: AbortController | undefined;

  const close = () => { running?.abort(); dismiss = () => {}; dialog.classList.remove("wide"); dialog.close(); };
  dismiss = close;
  // Escape stops the request first, and does not throw away a suggestion that was paid for.
  dialog.oncancel = (e) => { e.preventDefault(); if (running) running.abort(); else if (versions.hidden) close(); };
  cancel.onclick = () => { if (running) running.abort(); else close(); };
  use.onclick = () => {
    const now = cardAt(path);
    if (!now) { error.textContent = "This card is no longer there. Copy the suggestion if you want to keep it."; return; }
    const [summary] = ticked("summary"), keys = ((value(now, "keys") as unknown[] | null) ?? []).map(String);
    const added = ticked("key").map((input) => input.value).filter((k) => !keys.some((old) => old.toLowerCase() === k.toLowerCase()));
    close();
    if (summary) change(now, "summary", summary.value);
    if (added.length) change(now, "keys", [...keys, ...added]);
    changeBody(now, suggestion.value.trim());
    if (openPath === path) renderEditor();
    toast("It is in the card, not saved yet. Save to keep it, or Revert to go back.");
  };
  const show = () => {
    const busy = running !== undefined, again = !versions.hidden;
    box.disabled = organize.disabled = suggestion.disabled = extras.disabled = write.disabled = use.disabled = busy;
    language.disable(busy);
    write.textContent = busy ? "Writing…" : again ? "Try again" : "Write";
    write.className = again ? "" : "primary push";
    use.hidden = !again;
    cancel.textContent = busy ? "Stop" : "Cancel";
  };
  const send = async () => {
    const mine = running = new AbortController();
    error.textContent = note.textContent = "";
    show();
    try {
      const result = await api<Suggestion>("ai/suggest", { path, edit, idea: box.value, sections: organize.checked, language: language.value() }, mine.signal);
      suggestion.value = result.text;
      versions.hidden = false;
      dialog.classList.add("wide");
      note.textContent = result.cut ? "The answer was cut before its end. Try again, or finish it yourself."
        : result.outside ? "The model left some text outside the sections. Try again, or move it yourself."
        : result.missing.length ? `The model wrote nothing for ${listed(result.missing)}. Try again, or add it yourself.` : "";
      showExtras(result);
      countSize();
    } catch (e) {
      if (!mine.signal.aborted) error.textContent = e instanceof TypeError ? "Lore Builder does not answer. Is it still running?" : (e as Error).message;
    }
    running = undefined;
    show();
  };
  dialog.replaceChildren(h("form", { onsubmit: (e: Event) => { e.preventDefault(); void send(); } },
    helpLink("ai.html#write-a-card"), h("h2", {}, `Write ${nameOf(card)} with AI`),
    field(isEmpty ? "Your idea" : "What to change", box),
    hasSections && h("label", { className: "checkbox" }, organize, "Organize into sections"),
    language.element,
    h("details", {}, sentSize, sent),
    versions, extras, note, error,
    h("div", { className: "actions" }, use, write, cancel)));
  dialog.showModal();
}

const listed = (names: string[], and = "and") => names.length < 2 ? names.join() : `${names.slice(0, -1).join(", ")} ${and} ${names.at(-1)}`;

// --- Settings of the tool ---

/** The sections of the page, in order. To add one, add its name here with what it shows. */
const SETTINGS: Record<string, (settings: ToolSettings) => Child[]> = { AI: aiSettings, Cards: cardSettings, Git: gitSettings, Network: networkSettings };

async function openSettings(section = Object.keys(SETTINGS)[0]!) {
  let settings: ToolSettings;
  try { settings = await api<ToolSettings>("tool/settings", {}); }
  catch (e) { if (e instanceof ApiError && e.status === 403) return void await ask("Settings", "OK", h("p", {}, e.message)); throw e; }
  document.body.classList.add("in-settings");
  $("settings").hidden = false;
  showSettings(settings, section);
}

function closeSettings() {
  document.body.classList.remove("in-settings");
  $("settings").hidden = true;
  $("settings").replaceChildren();
  if (worldOpen()) void attempt(async () => { await refresh(); renderEditor(); }); // AI may be ready now
}

function showSettings(settings: ToolSettings, section: string) {
  $("settings").replaceChildren(
    h("nav", { ariaLabel: "Sections of the settings" }, h("button", { onclick: closeSettings }, "← Back"),
      ...Object.keys(SETTINGS).map((name) => {
        const button = h("button", { className: "card", onclick: () => showSettings(settings, name) }, name);
        if (name === section) button.setAttribute("aria-current", "true");
        return button;
      })),
    h("div", { className: "form" }, h("h2", {}, section), ...SETTINGS[section]!(settings).filter((c) => c !== false && c !== undefined)));
}

/** A form that shows its error, or what went well, next to its buttons. */
function settingsForm(content: Child[], save: () => Promise<string>, ...others: HTMLButtonElement[]) {
  const result = h("p", { role: "status" });
  const run = async (action: () => Promise<string>, busy: string) => {
    const buttons = [...form.querySelectorAll("button")];
    for (const b of buttons) b.disabled = true;
    result.className = "";
    result.textContent = busy;
    try { result.textContent = await action(); }
    catch (e) { result.className = "form-error"; result.textContent = e instanceof TypeError ? "Lore Builder does not answer. Is it still running?" : (e as Error).message; }
    for (const b of buttons) b.disabled = false;
  };
  const form: HTMLFormElement = h("form", { className: "form", onsubmit: (e: Event) => { e.preventDefault(); void run(save, "Saving…"); } },
    ...content, h("div", { className: "actions" }, h("button", { className: "primary" }, "Save"), ...others), result);
  return { form, run };
}

/** The folder is hidden on most systems. */
const folderButton = (of: "ai" | "network") => h("button", { type: "button", className: "open-folder", onclick: () => void attempt(() => api("tool/folder", { of })) }, "Open folder");

function aiSettings(settings: ToolSettings): Child[] {
  let { ai } = settings;
  const provider = h("select", {}, h("option", { value: "openrouter" }, "OpenRouter"), h("option", { value: "other" }, "Other, or a model on this computer"));
  provider.value = ai.provider;
  const url = h("input", { type: "url", value: ai.url, placeholder: "http://localhost:11434/v1" });
  const key = h("input", { type: "password", autocomplete: "off", spellcheck: false });
  const names = h("datalist", { id: "ai-models" }), model = h("input", { value: ai.model, required: true, spellcheck: false });
  model.setAttribute("list", names.id);
  const urlField = field("Address of its API, in the format of OpenAI", url), modelHint = h("p", { className: "hint" }), keyHint = h("p", { className: "hint" });
  let hasKey = ai.hasKey, savedUrl = ai.provider === "other" ? ai.url : "";
  const isOther = () => provider.value === "other";
  const sameProvider = () => (isOther() ? url.value.trim() : "") === savedUrl;
  const show = () => {
    urlField.hidden = !isOther();
    url.required = isOther();
    key.placeholder = hasKey && sameProvider() ? "Saved. Type another one to replace it" : isOther() ? "Often not needed on this computer" : "sk-or-…";
    remove.hidden = !hasKey;
    keyHint.textContent = `${isOther() ? "" : "Create one on openrouter.ai, under Keys, and give it a spending limit there. "}The key stays on this computer, outside your worlds: ${ai.file}`;
    modelHint.textContent = isOther() ? "Its name, as the provider writes it." : "Its name on openrouter.ai, such as openrouter/free, which picks a free model. Start typing to see the others.";
  };
  const fields = () => ({ provider: provider.value, url: url.value, key: key.value, model: model.value });
  const loadModels = async () => {
    try { names.replaceChildren(...(await api<string[]>("tool/ai/models", fields())).map((id) => h("option", { value: id }))); }
    catch { names.replaceChildren(); } // one can still type the name
  };
  const saved = (next: ToolSettings) => {
    hasKey = next.ai.hasKey;
    savedUrl = next.ai.provider === "other" ? next.ai.url : "";
    ({ ai } = Object.assign(settings, next));
    key.value = "";
    if (isOther()) url.value = next.ai.url;
    show();
  };
  const test = h("button", { type: "button", onclick: () => {
    if (form.reportValidity()) void run(async () => { await api("tool/ai/test", fields()); return "It works. Save to use it."; }, "Asking the model…");
  } }, "Test");
  const remove = h("button", { type: "button", onclick: () => void run(async () => {
    saved(await api<ToolSettings>("tool/ai", { ...fields(), key: "", removeKey: true }));
    return "The key is removed from this computer. It still works elsewhere until you delete it at the provider.";
  }, "Removing…") }, "Remove the key");
  const { form, run } = settingsForm([
    h("p", {}, "Optional. With it, “Write with AI” drafts the text of a card from your idea. You read it before it goes into the card."),
    field("Provider", provider), urlField,
    h("div", { className: "field" }, field("API key", key), keyHint, folderButton("ai")),
    h("div", { className: "field" }, field("Model", model), names, modelHint),
    h("p", { className: "hint" }, "What you ask is sent to this provider, with the card, the cards that contain it, the card of the world and a few words on the cards that are mentioned. None of your texts is sent before that. The provider may charge for each request, even a test."),
  ], async () => {
    saved(await api<ToolSettings>("tool/ai", fields()));
    return ai.ready ? "Saved. “Write with AI” is at the top of each card." : "Saved. It still needs a key.";
  }, test, remove);
  provider.onchange = url.onchange = () => { show(); void loadModels(); };
  key.onchange = () => { if (isOther()) void loadModels(); };
  show();
  if (!isOther() || url.value) void loadModels();
  return [form];
}

function cardSettings(settings: ToolSettings): Child[] {
  const limit = h("input", { type: "number", min: "1", required: true, value: String(settings.cards.maxTokens) });
  return [settingsForm([
    h("div", { className: "field" }, field("Limit for a card, in tokens", limit),
      h("p", { className: "hint" }, "The checks warn about a longer card, and AI is asked to stay under it. One token is about 4 characters. Several cards can be sent with the same message, so long ones fill the memory of the model sooner.")),
    h("p", { className: "hint" }, "A world can have its own limit: World settings…, in the menu of the world."),
  ], async () => {
    Object.assign(settings, await api<ToolSettings>("tool/cards", { maxTokens: limit.valueAsNumber }));
    return state.ownMaxTokens === undefined ? "Saved." : `Saved. ${state.name} keeps its own limit of ${state.ownMaxTokens}.`;
  }).form];
}

function gitSettings(settings: ToolSettings): Child[] {
  const repo = h("input", { value: settings.git.repo, spellcheck: false, placeholder: "https://github.com/name/repo" });
  return [settingsForm([
    h("p", {}, "Optional, for those who know git. “Publish…”, in the menu of a world, sends it to a git repo, to keep a copy elsewhere or to share it."),
    h("div", { className: "field" }, field("Git repo for your worlds", repo),
      h("p", { className: "hint" }, "Each world goes to its own folder in this repo. A repo is public or private as a whole, so a private one is safer here. To share a world, give it its own repo: World settings…, in the menu of the world.")),
    h("p", { className: "hint" }, "Create the repo first, on GitHub or any other host. Lore Builder uses the git of this computer and the way it already signs in, with an SSH key or over https. It never sees your password."),
  ], async () => {
    Object.assign(settings, await api<ToolSettings>("tool/git", { repo: repo.value }));
    repo.value = settings.git.repo;
    return settings.git.repo ? "Saved. Nothing is sent until you publish a world." : "Saved. Without a repo, nothing can be published.";
  }).form];
}

function networkSettings(settings: ToolSettings): Child[] {
  const { file, saved, error, needsRestart, addresses, refused } = settings.network;
  if (!saved) return [h("p", { className: "form-error" }, `The file of the settings cannot be read: ${error}`), h("p", {}, "Correct it by hand, or delete it to start again from the default settings."), h("div", { className: "path" }, file), folderButton("network")];
  const listen = h("input", { type: "checkbox", checked: saved.listen });
  const address = h("input", { value: saved.address, required: true }), port = h("input", { type: "number", min: "1", max: "65535", required: true, value: String(saved.port) });
  const lines = (text: string) => [...new Set(text.split(/[\n,]/).map((l) => l.trim()).filter(Boolean))];
  const whitelist = h("textarea", { rows: 4, value: saved.whitelist.join("\n"), placeholder: "192.168.1.20" }), hosts = h("textarea", { rows: 2, value: saved.hosts.join("\n"), placeholder: "lore.example.com" });
  const others = refused.filter((ip) => !saved.whitelist.includes(ip));
  const restart = "Close the window of Lore Builder and start it again to apply the changes.";
  const { form } = settingsForm([
    h("p", {}, "By default, only this computer can open the editor. You can also open it from your phone or another computer of your network."),
    needsRestart && h("p", { className: "banner" }, restart),
    h("label", { className: "checkbox" }, listen, "Let the devices below open the editor"),
    h("div", { className: "field" }, field("Allowed devices, one address or range per line", whitelist),
      h("p", { className: "hint" }, "Each of them can change and delete your worlds, and use your AI provider. Only add devices you trust. To find the address of a device, open the editor on it: it is refused, and shows its address."),
      ...others.map((ip) => h("p", { className: "hint" }, `Refused since the start: ${ip} `, h("button", { type: "button", onclick: (e: Event) => {
        whitelist.value = [...lines(whitelist.value), ip].join("\n");
        (e.target as HTMLElement).parentElement!.remove();
      } }, "Allow this device")))),
    h("details", { open: saved.hosts.length > 0 || saved.address !== "0.0.0.0" || saved.port !== 4545 }, h("summary", {}, "Advanced"),
      h("div", { className: "row" },
        field("Listen on", address), field("Port", port)),
      h("p", { className: "hint" }, `0.0.0.0 means all the networks of this computer${addresses.length ? `: ${addresses.join(", ")}` : ""}.`),
      h("div", { className: "field" }, field("Names given by a tunnel or a proxy, one per line", hosts),
        h("p", { className: "hint" }, "Through a tunnel, every visitor looks like this computer, so the list of devices stops nobody. The tunnel must ask for a login, or anyone on the internet can change and delete your worlds."))),
    h("div", { className: "path" }, `Saved in ${file}, which you can also edit by hand.`), folderButton("network"),
  ], async () => {
    const next = await api<ToolSettings>("tool/network", { listen: listen.checked, address: address.value.trim(), port: port.valueAsNumber, whitelist: lines(whitelist.value), hosts: lines(hosts.value) });
    Object.assign(settings, next);
    const now = next.network.saved!;
    if (!next.network.needsRestart) return "Saved.";
    return `Saved. ${restart}${now.listen ? ` Then open ${listed((now.address === "0.0.0.0" ? addresses : [now.address]).map((ip) => `http://${ip}:${now.port}`), "or") || "the address of this computer"} on the other device.` : ""}`;
  });
  return [form];
}

// --- Start ---

// A file dropped by mistake must not replace the page.
for (const type of ["dragover", "drop"] as const) document.addEventListener(type, (e) => { if (hasFiles(e)) e.preventDefault(); });
document.addEventListener("dragover", (e) => {
  $("editor").classList.toggle("dropping", hasFiles(e) && botForm !== undefined && tab === "bots" && !trashOpen && $("editor").contains(e.target as Node));
});
for (const type of ["dragleave", "drop"] as const) document.addEventListener(type, () => $("editor").classList.remove("dropping"));
$("editor").addEventListener("drop", (e) => {
  const file = botForm?.file, image = e.dataTransfer?.files[0];
  if (file && image && tab === "bots" && !trashOpen) void attempt(() => setImage(file, image));
});

$("export-menu").replaceChildren(...EXPORTS.map((e) => h("button", {
  onclick: () => { $("export-menu").hidePopover(); void attempt(e.action); },
}, h("span", {}, e.label, h("small", {}, e.note)))));
$("filter").oninput = renderTree;
$("trash").onclick = showTrash;
$("tab-world").onclick = () => showTab("world");
$("tab-bots").onclick = () => showTab("bots");
$("sim-text").oninput = schedulePreview;
$("import").onclick = () => void attempt(importWorld);
document.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") { e.preventDefault(); void attempt(() => (tab === "bots" ? saveBot() : saveOpen())); }
});
window.addEventListener("popstate", () => {
  if (!worldOpen()) return;
  if (document.body.classList.contains("in-settings")) closeSettings();
  showAddress();
});
window.addEventListener("beforeunload", (e) => { if (drafts.size || botDrafts.size) e.preventDefault(); });

async function openPage() {
  if (!worldRoot) return showHome();
  let backup: string | undefined;
  try { ({ backup } = await api<State>("state?opening")); }
  catch (e) {
    if (!(e instanceof ApiError)) throw e;
    await showHome();
    return toast(e.message);
  }
  document.querySelector("main")!.hidden = false;
  state = await api<State>("state");
  showAddress();
  await refresh();
  const events = new EventSource(`/api/events?world=${encodeURIComponent(worldRoot)}`);
  events.onmessage = () => { $("connection").textContent = ""; void attempt(() => refresh()); };
  stopWatching = () => events.close();
  events.onerror = () => { $("connection").textContent = "Lore Builder is not running anymore. Start it again to continue."; };
  if (backup) await ask("Your world was updated", "OK",
    h("p", {}, "Its cards are now stored the way this version expects: any card can contain others, and automatic lists are written {{children}}, or {{children:location}} for a single type. The ids did not change."),
    h("p", {}, "A copy of the world as it was before is in:"), h("div", { className: "path" }, backup));
}
void attempt(openPage);
