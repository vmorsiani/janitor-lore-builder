import type { CardView, Preview, State } from "../api.js";
import type { Meta } from "../core/card.js";
import type { NewCard } from "../core/edit.js";
import type { BuildResult } from "../core/export.js";
import type { ImportResult } from "../core/import.js";

/** Unsaved changes to a card, on top of the file version identified by `hash`. */
interface Draft { hash: string; fields: Meta; body?: string }

const LOGIC_LABELS: Record<string, string> = {
  and_any: "at least one is present",
  and_all: "all are present",
  not_any: "none is present",
  not_all: "not all are present",
};

let state: State = { universe: "", root: "", maxTokens: 300, cards: [], invalid: [], folders: [] };
let preview: Preview = { problems: [], hits: [], total: 0 };
let openPath: string | undefined;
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

class ApiError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

async function api<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api/${path}`, body === undefined ? {} : {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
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
  catch (e) { toast(e instanceof TypeError ? "The lore server does not answer. Is it still running?" : (e as Error).message); }
}

function ask(title: string, confirm: string, ...content: Child[]): Promise<boolean> {
  const dialog = $<HTMLDialogElement>("dialog");
  dialog.replaceChildren(h("form", { method: "dialog" },
    h("h2", {}, title), ...content,
    h("div", { className: "actions" },
      h("button", { className: "primary push", value: "ok" }, confirm),
      h("button", { type: "button", onclick: () => dialog.close("") }, "Cancel"))));
  dialog.returnValue = "";
  dialog.showModal();
  return new Promise((done) => dialog.addEventListener("close", () => done(dialog.returnValue === "ok"), { once: true }));
}

const messageList = (items: string[]) => h("ul", {}, ...items.map((i) => h("li", {}, i)));

// --- Cards and drafts ---

const cardAt = (path?: string) => state.cards.find((c) => c.path === path);
const folderOf = (path: string) => path.split("/").slice(0, -1).join("/");
const WORLD = "_index.md";
/** The card of an area or of the world: it describes its folder and stays in it. */
const isIndex = (path: string) => path.split("/").at(-1) === "_index.md";
const areaOf = (path: string) => /^districts\/[^/]+(?=\/)/.exec(path)?.[0];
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
  try {
    await api("save", { path, hash: draft.hash, edit: { fields: draft.fields, body: draft.body } });
  } catch (e) {
    if (e instanceof ApiError && e.status === 409) return refresh();
    throw e;
  }
  // Text typed while saving stays a draft, now on top of the saved version.
  const typedMeanwhile = JSON.stringify(draft) !== sent;
  if (!typedMeanwhile) drafts.delete(path);
  await refresh(false); // the form already shows what was saved
  if (typedMeanwhile) {
    const card = cardAt(path);
    if (card) draft.hash = card.hash;
    renderActions();
  }
}

async function move(path: string, dir: string) {
  const card = cardAt(path);
  if (!card || folderOf(path) === dir) return;
  const moved = await api<{ path: string }>("move", { path, hash: card.hash, dir });
  const draft = drafts.get(path);
  if (draft) { drafts.delete(path); drafts.set(moved.path, draft); }
  if (openPath === path) openPath = moved.path;
  reveal(moved.path);
  await refresh();
  toast(`${nameOf(cardAt(moved.path) ?? card)} moved to ${folderLabel(dir)}`);
}

async function trash(card: CardView) {
  const known = card.meta.id ? "Its id will be reported as gone until you accept the change when copying the JSON. " : "";
  if (!await ask(`Delete ${nameOf(card)}?`, "Delete", h("p", {}, `${known}The file is moved to the universe's .trash folder.`))) return;
  await api("trash", { path: card.path, hash: current(card).hash });
  drafts.delete(card.path);
  if (openPath === card.path) openPath = undefined;
  await refresh();
}

function select(path: string) {
  openPath = path;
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
  $("universe").textContent = state.universe;
  $("universe").title = state.root;
  document.title = `${state.universe} · Lore editor`;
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

function folderLabel(dir: string): string {
  const area = dir.endsWith("/poi") && areaOf(dir);
  return area ? areaName(area) : { characters: "Characters", _inbox: "Inbox, to be sorted" }[dir] ?? (dir || "world");
}

let dragged: string | undefined;

/** Folders closed in the tree, remembered by the browser for each universe. */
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
  if (areaOf(path)) closed.set(WORLD, false);
  if (isPoi(path) && areaOf(path)) closed.set(areaOf(path)!, false);
}

function cardButton(card: CardView): HTMLElement {
  const own = preview.problems.filter((p) => p.path === card.path);
  const level = own.some((p) => p.level === "error") ? "error" : own.length ? "warning" : undefined;
  const button = h("button", {
    className: `card${value(card, "enabled") === false ? " off" : ""}`,
    title: card.path, draggable: !isIndex(card.path),
    onclick: () => select(card.path),
    ondragstart: (e) => { dragged = card.path; e.dataTransfer!.effectAllowed = "move"; e.dataTransfer!.setData("text/plain", card.path); },
    ondragend: () => { dragged = undefined; renderTree(); },
  },
    h("span", { className: "label" }, nameOf(card)),
    drafts.has(card.path) && h("span", { className: "mark" }, "unsaved"),
    isPoi(card.path) && !bodyOf(card).trim() && h("span", { className: "mark", title: "Only a line in the area's list" }, "list only"),
    level && h("span", { className: `mark ${level}`, title: own.map((p) => p.message).join("\n") }, level === "error" ? "error" : String(own.length)));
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

/** Lets cards be dropped on `el` to move them to `dir`. */
function dropTarget(el: HTMLElement, dir: string): HTMLElement {
  el.ondragover = (e) => {
    if (!dragged || !dir || folderOf(dragged) === dir) return;
    e.preventDefault();
    el.classList.add("drop");
  };
  el.ondragleave = (e) => { if (!el.contains(e.relatedTarget as Node | null)) el.classList.remove("drop"); };
  el.ondrop = (e) => {
    e.preventDefault();
    const path = dragged;
    dragged = undefined;
    el.classList.remove("drop");
    if (path) void attempt(() => move(path, dir));
  };
  return el;
}

function renderTree() {
  if (dragged) return; // rebuilding the tree would cancel the drag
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
    return [dropTarget(h("div", { className: "group" },
      h("div", { className: "row-line" }, h("h3", {}, label),
        dir !== "" && dir !== "_inbox" && addButton(dir === "characters" ? "New character" : `New card in ${label}`, () => createNew("card", dir))),
      ...cards.map(cardButton),
      !cards.length && h("div", { className: "empty" }, "No card yet")), dir)];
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
  const world = cardAt(WORLD), worldOpen = isOpen(WORLD);
  const worldGroup = h("div", { className: "group" },
    h("h3", {}, "World"),
    h("div", { className: "row-line" },
      toggleButton(WORLD, "the world", worldOpen),
      world ? cardButton(world) : missingButton("World", () => createNew("world")),
      !worldOpen && h("span", { className: "mark" }, String(areaFolders.length)),
      addButton("New area", () => createNew("area"))),
    worldOpen && h("div", { className: "children" }, ...areaFolders.flatMap(area),
      !areaFolders.length && h("div", { className: "empty" }, "No area yet, add one with +")));

  const others = state.folders.filter((f) => f !== "characters" && !areaOf(f));
  if (state.cards.some((c) => folderOf(c.path) === "" && !isIndex(c.path))) others.push("");
  const keyOf = (el: Element | null | undefined) => el instanceof HTMLElement ? el.dataset.key ?? el.title : "";
  const focused = keyOf(document.activeElement?.closest("#tree button"));
  $("tree").replaceChildren(...group("characters"), worldGroup, ...others.flatMap(group),
    ...state.invalid.map((i) => h("div", { className: "group" },
      h("div", { className: "empty" }, h("span", { className: "mark error" }, "unreadable "), `${i.path}: ${i.message}`))));
  if (focused) [...document.querySelectorAll<HTMLElement>("#tree button")].find((b) => keyOf(b) === focused)?.focus();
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
    const typed = input.value.split(",").map((w) => w.trim()).filter(Boolean);
    input.value = "";
    const next = [...new Set([...words(), ...typed])];
    if (typed.length && !same(next, words())) update(next);
  };
  input.onkeydown = (e) => {
    if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); commit(); }
    else if (e.key === "Backspace" && !input.value && words().length) update(words().slice(0, -1));
  };
  input.oninput = () => { if (input.value.includes(",")) commit(); };
  input.onblur = () => { if (input.value.trim()) setTimeout(commit); };
  draw();
  return h("div", { className: "field" }, h("span", {}, label), box);
}

function renderEditor() {
  const card = cardAt(openPath);
  formPath = openPath;
  if (!card) {
    actions = h("div");
    banner = h("div");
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
    ...[...new Set([folderOf(card.path), ...state.folders])].map((f) => h("option", { value: f }, folderLabel(f))));
  folder.value = folderOf(card.path);
  folder.onchange = () => void attempt(async () => {
    try { await move(card.path, folder.value); } finally { folder.value = folderOf(openPath ?? card.path); }
  });

  banner = h("div");
  actions = h("div", { className: "actions" });
  count = h("span", { className: "count" });
  rendered = h("pre");
  $("editor").replaceChildren(h("div", { className: "form" },
    banner,
    h("div", { className: "title" }, field("Name", textInput(card, "name", card.name))),
    h("div", { className: "row" },
      !isIndex(card.path) && field("Folder", folder, "wide"),
      field("Position in the lorebook", numberInput(card, "order", "last"))),
    (poi || area) && h("div", { className: "row" },
      field(poi ? "Short description in the area's list" : "Short description in the world's list",
        textInput(card, "summary", poi ? "Without it, the place is not listed" : "Without it, only the name is listed"), "wide"),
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
        checkbox(card, "enabled", "Enabled", true), checkbox(card, "constant", "Always active", false),
        checkbox(card, "matchWholeWords", "Match whole words", true), checkbox(card, "case_sensitive", "Case sensitive", false)),
      h("div", { className: "row" },
        field("Probability (%)", numberInput(card, "probability", "100")),
        field("Minimum messages", numberInput(card, "minMessages", "0"))),
      h("div", { className: "row" }, tagInput(card, "tags", "Tags", card.folderTags))),
    h("details", { open: isIndex(card.path) }, h("summary", {}, "Text as the model gets it"), rendered),
    h("div", { className: "path" }, `world/${card.path}`, h("br"), `id: ${card.meta.id ?? "none yet, JanitorAI assigns it on upload"}`)));
  renderActions();
  renderCount();
}
let detailsOpen = false;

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
    h("button", { disabled: !draft, onclick: discard }, "Revert"),
    h("button", { className: "danger push", onclick: () => void attempt(() => trash(card)) }, "Delete…"));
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
      !hit.triggered && h("small", {}, `secondary keys found: ${hit.secondary.join(", ") || "none"}`))),
    ...(typed ? [h("div", { className: "total" }, preview.hits.length ? `~${preview.total} tokens injected` : "No entry triggers.")] : []));
  $("problem-count").textContent = preview.problems.length ? `(${preview.problems.length})` : "";
  $("problems").replaceChildren(...(preview.problems.length ? preview.problems.map((p) => {
    const card = cardAt(p.path);
    return h("div", { className: `problem ${p.level}` },
      h("span", { className: "level" }, p.level === "error" ? "Error: " : "Warning: "), p.message,
      p.path !== undefined && h("small", {}, card ? openButton(card.path, nameOf(card)) : p.path));
  }) : [h("p", { className: "empty" }, "Nothing to report.")]));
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
      ? ` ${result.withoutId.length} without an id: once uploaded, download the JSON from JanitorAI and import it here.` : "";
    toast(`${result.count} entries copied (~${result.tokens} tokens).${waiting}`);
  }
}

async function importFile(data: unknown, acceptIds = false): Promise<void> {
  const result = await api<ImportResult>("import", { data, acceptIds });
  if (result.errors.length) {
    const retry = await ask("Nothing was imported", result.needsAcceptIds ? "Accept the new ids" : "OK", messageList(result.errors));
    if (retry && result.needsAcceptIds) await importFile(data, true);
    return;
  }
  await refresh();
  await ask("Import done", "OK", h("p", {}, `${result.updated} card(s) updated, ${result.created} new in the inbox.`), messageList(result.messages));
}

/** Asks for a name, then creates and opens the card. `dir`: see NewCard. */
async function createNew(kind: NewCard["kind"], dir?: string) {
  const title = kind === "world" ? "Describe the world" : kind === "area" ? (dir ? `Describe ${areaName(dir)}` : "New area")
    : dir === "characters" ? "New character" : dir!.endsWith("/poi") ? `New place in ${folderLabel(dir!)}` : `New card in ${folderLabel(dir!)}`;
  const name = h("input", { required: true, autofocus: true, value: kind === "area" && dir ? areaName(dir) : "" });
  if (!await ask(title, "Create", field("Name", name))) return;
  const { path } = await api<{ path: string }>("create", { name: name.value, kind, dir } satisfies NewCard);
  openPath = path;
  reveal(path);
  await refresh();
}

$("copy").onclick = () => void attempt(() => copyJson());
$("filter").oninput = renderTree;
$("sim-text").oninput = schedulePreview;
$("import").onclick = () => $("import-file").click();
$("import-file").onchange = () => void attempt(async () => {
  const input = $<HTMLInputElement>("import-file"), file = input.files?.[0];
  if (!file) return;
  const text = await file.text();
  input.value = "";
  if (drafts.size) return toast(`Save or revert first: ${[...drafts.keys()].join(", ")}`);
  let data: unknown;
  try { data = JSON.parse(text.replace(/^﻿/, "")); } catch { return toast(`${file.name} is not valid JSON`); }
  await importFile(data);
});
document.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") { e.preventDefault(); void attempt(() => save()); }
});
window.addEventListener("beforeunload", (e) => { if (drafts.size) e.preventDefault(); });

const events = new EventSource("/api/events");
events.onmessage = () => { $("connection").textContent = ""; void attempt(() => refresh()); };
events.onerror = () => { $("connection").textContent = "Disconnected from the lore server"; };
