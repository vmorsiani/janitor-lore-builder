/** The JSON exchanged between the server and the web page. */
import type { AiView } from "./core/ai.js";
import type { Bot } from "./core/bots.js";
import type { Meta } from "./core/card.js";
import type { Config } from "./core/config.js";
import type { Edit } from "./core/edit.js";
import type { Problem } from "./core/lint.js";
import type { SimHit } from "./core/sim.js";
import type { Trashed } from "./core/trash.js";
import type { DeletedWorld, WorldInfo } from "./core/worlds.js";

/** Header, or query parameter, naming the folder of the world a request is about (URI-encoded). */
export const WORLD_HEADER = "x-world";

/** What the start screen shows. */
export interface Home {
  app: "lore-builder";
  version: string;
  recent: WorldInfo[];
  /** The worlds that can be restored, latest first. */
  deleted: (DeletedWorld & { name: string })[];
  /** Where the folders of new worlds go unless the user chooses another folder. */
  defaultFolder: string;
  separator: string;
}

export interface CardView {
  path: string;
  /** Hash of the file, sent back when saving to detect changes made on disk. */
  hash: string;
  name: string;
  meta: Meta;
  body: string;
  folderTags: string[];
}

export interface State {
  name: string;
  /** Full path of the universe folder. */
  root: string;
  /** The limit for a card: the one of the world, or else the default one. */
  maxTokens: number;
  ownMaxTokens?: number;
  defaultMaxTokens: number;
  genericKeys: string[];
  /** The language AI writes in, in this world. Missing: it follows the card. */
  language?: string;
  cards: CardView[];
  invalid: { path: string; message: string }[];
  /** The folders of the sections. */
  sections: string[];
  trash: Trashed[];
  bots: Bot[];
  invalidBots: { file: string; message: string }[];
  /** When the world was just converted to the current layout: the folder of the copy made before. */
  backup?: string;
  /** Whether AI is set up, and whether this page may change the settings of the tool: only on the computer that runs it. */
  ai: { ready: boolean; canSetUp: boolean };
  /** Where the world is published: its own repo, or else the one of the settings. Both are empty when there is none. */
  git: { repo: string; ownRepo: string };
}

/** The settings of the tool, which are not those of a world. */
export interface ToolSettings {
  ai: AiView;
  cards: { maxTokens: number };
  git: { repo: string };
  network: {
    /** The file of the settings. */
    file: string;
    /** What the file says now. Missing if it cannot be read: see `error`. */
    saved?: Config;
    error?: string;
    /** Whether the file changed since the start: it is only read then. */
    needsRestart: boolean;
    /** The addresses of this computer on its networks. */
    addresses: string[];
    /** The devices refused since the start. */
    refused: string[];
  };
}

export interface PreviewRequest { text: string; path?: string; edit?: Edit }

export interface Preview {
  problems: Problem[];
  hits: SimHit[];
  total: number;
  /** Size of the whole lorebook. */
  entries: number;
  tokens: number;
  /** The open card as sent to the model, draft included. */
  open?: { rendered: string; tokens: number };
}
