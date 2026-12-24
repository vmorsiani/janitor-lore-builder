/** The JSON exchanged between the server and the web page. */
import type { Meta } from "./core/card.js";
import type { Edit } from "./core/edit.js";
import type { Problem } from "./core/lint.js";
import type { SimHit } from "./core/sim.js";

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
  universe: string;
  /** Full path of the universe folder. */
  root: string;
  maxTokens: number;
  cards: CardView[];
  invalid: { path: string; message: string }[];
  folders: string[];
}

export interface PreviewRequest { text: string; path?: string; edit?: Edit }

export interface Preview {
  problems: Problem[];
  hits: SimHit[];
  total: number;
  /** The open card as sent to the model, draft included. */
  open?: { rendered: string; tokens: number };
}
