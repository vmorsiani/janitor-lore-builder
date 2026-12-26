/** Writing with AI: the settings of the provider, kept outside the worlds, and the requests to it. */
import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { type Card, LoreError, tokens } from "./card.js";
import { applyEdit, type Edit } from "./edit.js";
import { isGenerated, listsOf, parentsOf, render } from "./export.js";
import { addList, beforeHeadings, headingsToFill, LIST, typeOf, withHeadings, withoutEmptyHeadings } from "./sections.js";
import type { Universe } from "./universe.js";

export const OPENROUTER = "https://openrouter.ai/api/v1";

export interface AiSettings {
  provider: "openrouter" | "other";
  /** Where the API of the provider is, in the format of OpenAI. */
  url: string;
  key: string;
  model: string;
}
/** What the page gets: never the key. */
export interface AiView { provider: AiSettings["provider"]; url: string; model: string; hasKey: boolean; ready: boolean; file: string }
/** What the page sends. Without `key`, the saved one is kept, unless the address changes: it would go to someone else. */
export interface AiChange { provider?: unknown; url?: unknown; model?: unknown; key?: unknown; removeKey?: unknown }

/** A provider on one's own computer often needs no key. */
const isReady = (s: AiSettings) => s.model !== "" && (s.key !== "" || s.provider === "other");

export class AiStore {
  constructor(private readonly file = join(homedir(), ".lore-builder-ai.json")) {}

  read(): AiSettings {
    let data: any;
    try { data = JSON.parse(readFileSync(this.file, "utf8")); } catch { /* missing or damaged: not set up */ }
    const text = (v: unknown) => (typeof v === "string" ? v : "");
    const provider = data?.provider === "other" ? "other" : "openrouter";
    return { provider, url: provider === "other" ? text(data?.url) : OPENROUTER, key: text(data?.key), model: text(data?.model) };
  }

  view(): AiView {
    const s = this.read();
    return { provider: s.provider, url: s.provider === "other" ? s.url : "", model: s.model, hasKey: s.key !== "", ready: isReady(s), file: this.file };
  }

  /** The settings with these changes, not saved. */
  with({ provider, url, model, key, removeKey }: AiChange): AiSettings {
    const now = this.read(), text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
    const next: AiSettings = { provider: provider === "other" ? "other" : "openrouter", url: OPENROUTER, key: text(key), model: text(model) };
    if (next.provider === "other") next.url = checkUrl(text(url));
    if (/[^\x21-\x7e]/.test(next.key)) throw new LoreError("This API key has a space or a character that a key cannot have. Copy it again.");
    if (!next.key && removeKey !== true && next.url === now.url) next.key = now.key;
    return next;
  }

  save(change: AiChange): AiView {
    const text = JSON.stringify(this.with(change), null, 2) + "\n", temporary = `${this.file}.tmp`;
    // Only for the user of this computer. The mode does not apply to a file that already exists.
    if (existsSync(temporary)) chmodSync(temporary, 0o600);
    writeFileSync(temporary, text, { mode: 0o600 });
    renameSync(temporary, this.file);
    return this.view();
  }
}

function checkUrl(url: string): string {
  let parsed: URL;
  try { parsed = new URL(url); } catch { throw new LoreError("Give the address of the provider, such as http://localhost:11434/v1"); }
  if (!/^https?:$/.test(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new LoreError("The address of the provider must look like http://localhost:11434/v1");
  }
  return parsed.href.replace(/\/+$/, "").replace(/\/chat\/completions$/, "");
}

export interface Message { role: "system" | "user"; content: string }

const TIMEOUT_MS = 180_000;

async function call(settings: AiSettings, path: string, body: unknown, signal?: AbortSignal): Promise<any> {
  const host = new URL(settings.url).host, timeout = AbortSignal.timeout(TIMEOUT_MS);
  let status: number, text: string;
  try {
    const res = await fetch(`${settings.url}/${path}`, {
      method: body === undefined ? "GET" : "POST", redirect: "error", signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: { ...(body !== undefined && { "Content-Type": "application/json" }), ...(settings.key && { Authorization: `Bearer ${settings.key}` }) },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    status = res.status;
    text = await res.text();
  } catch {
    if (signal?.aborted) throw new LoreError("Cancelled.");
    throw new LoreError(timeout.aborted ? `${host} took too long to answer. Try again, or choose another model.` : `Cannot reach ${host}. Check the address and your connection.`);
  }
  let data: any;
  try { data = JSON.parse(text); } catch { /* not JSON: see below */ }
  // Some providers report an error with the status of a success.
  const error = data?.error, code = status >= 400 ? status : Number(error?.code) || (error ? 500 : 0);
  if (!code && data) return data;
  const said = String((typeof error === "string" ? error : error?.message) ?? "").replaceAll(settings.key || "\0", "…").slice(0, 300);
  const reason = code === 401 || code === 403 ? "refused the API key. Check it in Settings."
    : code === 402 ? "says that this account has not enough credit."
    : code === 404 ? "does not know this model or this address. Check them in Settings."
    : code === 429 ? "gets too many requests for now. Wait a little, or choose another model."
    : code ? "could not answer." : "did not answer as expected. Is its address right?";
  throw new LoreError(`${host} ${reason}${said ? ` It says: ${said}` : ""}`);
}

/** Sends messages to the model. `cut` tells that the answer reached the limit before its end. */
export async function complete(settings: AiSettings, messages: Message[], signal?: AbortSignal): Promise<{ text: string; cut: boolean }> {
  if (!isReady(settings)) throw new LoreError("AI is not set up yet: give a provider, a key and a model in Settings.");
  // Without a limit, OpenRouter asks for enough credit for the longest answer the model could give.
  const data = await call(settings, "chat/completions", { model: settings.model, messages, ...(settings.provider === "openrouter" && { max_tokens: 8000 }) }, signal);
  const choice = data.choices?.[0], content = choice?.message?.content, cut = choice?.finish_reason === "length";
  const text = (typeof content === "string" ? content : "").replace(/^\s*<think>[\s\S]*?<\/think>/, "").trim();
  if (!text) throw new LoreError(cut ? "The model thought for so long that it had no room left to answer. Choose another model." : "The model gave an empty answer. Try again, or choose another model.");
  return { text, cut };
}

/** Checks the provider, the key and the model with a very short question. */
export const testAi = async (settings: AiSettings) => { await complete(settings, [{ role: "user", content: "Reply with the word OK." }]); };

/** The names of the models of the provider. */
export async function listModels(settings: AiSettings): Promise<string[]> {
  // The list of OpenRouter is public: the key stays here.
  const { data } = await call(settings.provider === "openrouter" ? { ...settings, key: "" } : settings, "models", undefined);
  return Array.isArray(data) ? data.map((m) => String(m?.id ?? "")).filter(Boolean).sort() : [];
}

/** What the model gets about a card. `names` lists the cards it comes from. */
export interface AiContext { names: string[]; text: string; tokens: number }

function cardsFor(universe: Universe, path: string, edit?: Edit): { card: Card; cards: Card[] } {
  const { cards } = universe.load(), i = cards.findIndex((c) => c.rel === path);
  if (i < 0) throw new LoreError(`${path} is no longer there.`);
  if (edit) cards[i] = applyEdit(cards[i]!, edit);
  return { card: cards[i]!, cards };
}

/** The card, those that contain it and the one of the world, with the unsaved changes of the page. */
export function aiContext(universe: Universe, path: string, edit?: Edit): AiContext {
  const { card, cards } = cardsFor(universe, path, edit);
  const around = [...cards.filter((c) => c.isWorld && c !== card), ...parentsOf(card, cards).reverse()];
  const lists = isGenerated(card) ? Object.entries(listsOf(card, cards)) : [];
  const headings = card.isWorld ? [] : headingsToFill(card.body, card.tags);
  const parts = [
    ...around.map((c) => `<entry name="${c.name}">\n${render(c, cards) || "(no text)"}\n</entry>`),
    `The entry to write:\nName: ${card.name}\nType: ${card.isWorld ? "the world itself" : typeOf(card.tags).label}`
      + (card.summary ? `\nShort description: ${card.summary}` : "") + (card.keys.length ? `\nKeys: ${card.keys.join(", ")}` : ""),
    ...lists.map(([placeholder, list]) => `${placeholder} stands for this list:\n${list || "(empty)"}`),
    `Its current text:\n<text>\n${withoutEmptyHeadings(card.body).trim() || "(empty)"}\n</text>`,
    ...(headings.length ? [`The sections of its text, in this order, with what each one is about:\n${headings.map((h) => `## ${h.title}\n(${h.hint})`).join("\n")}`] : []),
  ];
  const text = parts.join("\n\n");
  return { names: [card.name, ...around.map((c) => c.name).reverse()], text, tokens: tokens(text) };
}

const instructions = (limit: number) => `You write entries of a lorebook for roleplay. An entry is given to a chat model when one of its keys comes up in the chat, so that it knows this part of the world.

- Write facts that help to play: what it is, what makes it particular, what one can notice. Be concrete, and avoid clichés.
- Agree with the other entries. They are only context: do not repeat them.
- Stay under ${limit} tokens for the whole text, headings included, about ${Math.round(limit * 0.7)} words. Shorter is better.
- Write in the language of the current text. If it is empty, use the language of the other entries, whatever the language of the request.
- If the current text is not empty, change only what the request is about.
- If sections are given, write under every one of them, with its heading exactly as given, such as "## Name", and without its description. Nothing goes before the first heading or outside the sections: move what the current text has there into the section it belongs to. Do not say the same thing in two sections.
- If no sections are given, keep the form of the current text, with its headings if it has some.
- Keep every {{…}} exactly as it is, on its own line if it is on its own line. Never write what {{user}} does, says or feels.
- Reply with the new text of the entry only: no title, no comment, no code block.`;

/** Asks for a text for a card. It is only a suggestion: nothing is written. */
export async function suggestText(universe: Universe, settings: AiSettings, { path, edit, idea }: { path: string; edit?: Edit; idea: string }, signal?: AbortSignal) {
  if (typeof idea !== "string" || !idea.trim()) throw new LoreError("Say what you want first.");
  const { card } = cardsFor(universe, path, edit), headings = card.isWorld ? [] : headingsToFill(card.body, card.tags), context = aiContext(universe, path, edit);
  const { text, cut } = await complete(settings, [
    { role: "system", content: instructions(universe.config().maxTokens) },
    { role: "user", content: `${context.text}\n\nThe request:\n${idea.trim()}` },
  ], signal);
  const fenced = /^```\w*\n([\s\S]*?)\n```$/.exec(text)?.[1] ?? text;
  // A list that the model forgot would take the cards inside out of the text.
  const lost = [...new Set(card.body.match(new RegExp(LIST, "gi")) ?? [])].filter((list) => !fenced.includes(list));
  const written = withoutEmptyHeadings(withHeadings(fenced.trim(), headings));
  return { text: lost.reduce((all, list) => addList(all, list), written), cut, outside: headings.length > 0 && beforeHeadings(written) !== "" };
}
