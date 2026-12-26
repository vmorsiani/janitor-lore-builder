/** Writing with AI: the settings of the provider, kept outside the worlds, and the requests to it. */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type Card, LoreError, tokens } from "./card.js";
import { applyEdit, type Edit } from "./edit.js";
import { isGenerated, listsOf, parentsOf, render } from "./export.js";
import { addList, beforeHeadings, type Heading, headingsIn, headingsToFill, LIST, typeOf, withHeadings, withoutEmptyHeadings } from "./sections.js";
import { languageIn } from "./languages.js";
import { mentionFinder } from "./mentions.js";
import { settingsFolder } from "./settings-folder.js";
import { matches } from "./sim.js";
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
  constructor(private readonly file = join(settingsFolder(), "ai.json")) {}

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
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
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

/** What the page sends. Without `sections`, the text keeps its form. Without `language`, it is the one of the world, and an empty one follows the card. */
export interface AiRequest { path: string; edit?: Edit; idea?: string; sections?: boolean; language?: string }
/** What the model gets about a card. `names` lists the cards sent whole, and `mentioned` those with only a few words. */
export interface AiContext { names: string[]; mentioned: string[]; text: string; tokens: number }

/** How many of the cards that are mentioned go along, and how much of the text of one without a short description. */
const MENTIONED = 15, EXCERPT = 300;

function cardsFor(universe: Universe, path: string, edit?: Edit): { card: Card; cards: Card[] } {
  const { cards } = universe.load(), i = cards.findIndex((c) => c.rel === path);
  if (i < 0) throw new LoreError(`${path} is no longer there.`);
  if (edit) cards[i] = applyEdit(cards[i]!, edit);
  return { card: cards[i]!, cards };
}

const headingsOf = (card: Card, sections: boolean) => (sections && !card.isWorld ? headingsToFill(card.body, card.tags) : []);

/** Whether some of the text is outside the sections: sorting it is then a request by itself. */
const isToSort = (card: Card, headings: Heading[]) => headings.length > 0 && beforeHeadings(card.body) !== "";

/** The first lines of a text, without its headings. */
function excerpt(text: string): string {
  const plain = text.replace(/^#.*$/gm, "").replace(/\s+/g, " ").trim();
  return plain.length > EXCERPT ? `${plain.slice(0, EXCERPT).replace(/\s\S*$/, "")}…` : plain;
}

/** The card, those that contain it, the one of the world and a few words on those it mentions, with the unsaved changes of the page. */
export function aiContext(universe: Universe, { path, edit, idea, sections = true }: AiRequest): AiContext {
  const { card, cards } = cardsFor(universe, path, edit);
  const around = [...cards.filter((c) => c.isWorld && c !== card), ...parentsOf(card, cards).reverse()];
  const lists = isGenerated(card) ? Object.entries(listsOf(card, cards)) : [];
  const headings = headingsOf(card, sections);
  const find = mentionFinder(cards.filter((c) => !c.isWorld).map((c) => ({ path: c.rel, name: c.name, keys: c.keys })), universe.config().genericKeys);
  const paths = find([idea, card.summary, card.body].filter((t) => typeof t === "string").join("\n\n"));
  const mentioned = paths.map((p) => cards.find((c) => c.rel === p)!).filter((c) => c !== card && !around.includes(c)).slice(0, MENTIONED);
  const parts = [
    ...around.map((c) => `<entry name="${c.name}">\n${render(c, cards) || "(no text)"}\n</entry>`),
    ...(mentioned.length ? [`Other entries that are mentioned:\n${mentioned.map((c) => `- ${c.name}: ${c.summary || excerpt(render(c, cards)) || "(no text)"}`).join("\n")}`] : []),
    `The entry to write:\nName: ${card.name}\nType: ${card.isWorld ? "the world itself" : typeOf(card.tags).label}`
      + (card.summary ? `\nShort description: ${card.summary}` : "") + (card.keys.length ? `\nKeys: ${card.keys.join(", ")}` : ""),
    ...lists.map(([placeholder, list]) => `${placeholder} stands for this list:\n${list || "(empty)"}`),
    `Its current text:\n<text>\n${withoutEmptyHeadings(card.body).trim() || "(empty)"}\n</text>`,
    ...(headings.length ? [`The sections of its text, in this order, with what each one is about:\n${headings.map((h) => `## ${h.title}\n(${h.hint})`).join("\n")}`] : []),
    ...(isToSort(card, headings) ? ["Sort the current text into these sections, and keep all its facts."] : []),
  ];
  const text = parts.join("\n\n");
  return { names: [card.name, ...around.map((c) => c.name).reverse()], mentioned: mentioned.map((c) => c.name), text, tokens: tokens(text) };
}

/** The language to write in: the one that was chosen, or else the one of what the user wrote for this card. */
function languageRule(language: string | undefined, card: Card, idea: string): string {
  if (language) return `Write in ${language}, whatever the language of the request and of the other entries. If the current text is in another language, translate it.`;
  const hasText = withoutEmptyHeadings(card.body.replace(new RegExp(LIST, "gi"), "")).trim() !== "";
  const source = hasText ? "current text" : idea ? "request" : card.summary ? "short description" : "";
  return source ? `Write in the language of the ${source}, whatever the language of the other entries.` : "Write in the language of the other entries.";
}

const instructions = (limit: number, withKeys: boolean, language: string) => `You write entries of a lorebook for roleplay. An entry is given to a chat model when one of its keys comes up in the chat, so that it knows this part of the world.

- Write facts that help to play: what it is, what makes it particular, what one can notice. Be concrete, and avoid clichés.
- Agree with the other entries. They are only context: do not repeat them.
- Stay under ${limit} tokens for the whole text, headings included, about ${Math.round(limit * 0.7)} words. Shorter is better.
- ${language} Names of people and places stay as they are, and so do the headings of the sections.
- If the current text is not empty, change only what the request is about.
- If sections are given, write under every one of them, with its heading exactly as given, such as "## Name", and without its description. Nothing goes before the first heading or outside the sections: move what the current text has there into the section it belongs to. Do not say the same thing in two sections.
- If no sections are given, keep the form of the current text, with its headings if it has some.
- Keep every {{…}} exactly as it is, on its own line if it is on its own line. Never write what {{user}} does, says or feels.
- If the request is not about the text, give the current text back as it is.

Reply in this form, without a title, a comment or a code block:
<text>
the new text of the entry
</text>${withKeys ? `
<short>its short description, for a list of entries: one line of at most 12 words, without its name, in the language of the text</short>
<keys>
up to 5 new keys, one per line
</keys>

A key is a word or a name that someone would write in the chat when they talk about this entry. Only a whole word counts, in any case. People chat in the language of the text, so give the keys in that language, but do not translate names. Give what the current keys miss: a shorter name, a nickname, another spelling, what people of the world call it. A key must not come up when they talk about something else. If you give an everyday word all the same, end its line with " !". Leave <keys> empty if the current keys are enough.` : ""}`;

export interface SuggestedKey { key: string; /** Why it may trigger too often. */ warning?: string }
export interface Suggestion {
  text: string;
  /** The answer reached the limit before the end of the text. */
  cut: boolean;
  /** Some of the text is not in the sections of the card. */
  outside: boolean;
  /** The sections that the answer left out. */
  missing: string[];
  /** Another short description, if there is one. */
  summary?: string;
  /** Keys that the card does not have. */
  keys: SuggestedKey[];
}

/** How many other cards a word comes up in before it is too common. */
const COMMON = 3;

function suggestedKeys(lines: string, card: Card, cards: Card[], generic: Set<string>): SuggestedKey[] {
  const seen = new Set(card.keys.map((k) => k.toLowerCase())), others = cards.filter((c) => c !== card && !c.isDraft), found: SuggestedKey[] = [];
  for (const line of lines.split(/[\n,]/)) {
    const [, word = "", mark] = /^\s*(?:[-*•]\s+)?["“'`]?(.*?)["”'`]?\s*(!)?\s*$/.exec(line)!, key = word.trim(), low = key.toLowerCase();
    if (!key || key.length > 60 || /^\/|[<>{}]/.test(key) || seen.has(low)) continue;
    seen.add(low);
    const owners = others.filter((c) => c.keys.some((k) => k.toLowerCase() === low)), uses = others.filter((c) => matches(key, c.text, card)).length;
    const warning = generic.has(low) ? "too common in this world, by its settings"
      : owners.length ? `also a key of ${owners.map((c) => c.name).join(", ")}`
      : uses >= COMMON ? `it comes up in ${uses} other cards`
      : mark ? "an everyday word, it may trigger too often" : undefined;
    found.push({ key, ...(warning && { warning }) });
  }
  return found.slice(0, 8);
}

/** Asks for a text for a card, with a short description and keys. It is only a suggestion: nothing is written. */
export async function suggestText(universe: Universe, settings: AiSettings, request: AiRequest, signal?: AbortSignal): Promise<Suggestion> {
  const { path, edit, sections = true } = request, idea = typeof request.idea === "string" ? request.idea.trim() : "";
  const { card, cards } = cardsFor(universe, path, edit), config = universe.config(), headings = headingsOf(card, sections), context = aiContext(universe, { path, edit, idea, sections });
  if (!idea && !isToSort(card, headings)) throw new LoreError("Say what you want first.");
  const language = request.language === undefined ? config.language : languageIn(request.language);
  if (request.language && !language) throw new LoreError("Give the language by its name only, such as French.");
  const { text, cut } = await complete(settings, [
    { role: "system", content: instructions(config.maxTokens, !card.isWorld, languageRule(language, card, idea)) },
    { role: "user", content: `${context.text}${idea && `\n\nThe request:\n${idea}`}${headings.length ? `\n\nWrite the text in its sections: ${headings.map((h) => `"## ${h.title}"`).join(", ")}.` : ""}${language ? `\n\nWrite in ${language}.` : ""}` },
  ], signal);
  const answer = /^```\w*\n([\s\S]*?)\n```$/.exec(text)?.[1] ?? text;
  const part = (name: string) => new RegExp(`<${name}>([\\s\\S]*?)</${name}>`, "i").exec(answer)?.[1]?.trim();
  // Some models forget the form: then everything before the other parts is the text.
  const whole = part("text"), fenced = whole ?? answer.replace(/<(short|keys)>[\s\S]*/i, "").replace(/<\/?text>/gi, "").trim();
  const summary = card.isWorld ? undefined : part("short")?.replace(/\s+/g, " ");
  // A list that the model forgot would take the cards inside out of the text.
  const lost = [...new Set(card.body.match(new RegExp(LIST, "gi")) ?? [])].filter((list) => !fenced.includes(list));
  const written = withoutEmptyHeadings(withHeadings(fenced, headings));
  return {
    text: lost.reduce((all, list) => addList(all, list), written), cut: cut && !whole, outside: headings.length > 0 && beforeHeadings(written) !== "",
    missing: headings.filter((h) => !headingsIn(written).has(h.title.toLowerCase())).map((h) => h.title),
    ...(summary && summary !== card.summary && { summary }),
    keys: card.isWorld ? [] : suggestedKeys(part("keys") ?? "", card, cards, config.genericKeys),
  };
}
