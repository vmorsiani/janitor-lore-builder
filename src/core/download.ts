/** Gets a world from the address of a public repo on GitHub, without git and without an account. */
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { gunzipSync } from "node:zlib";
import { parse } from "yaml";
import { LoreError } from "./card.js";
import { folderName } from "./names.js";
import { Universe, writeAtomic } from "./universe.js";
import { isWorldFile } from "./world-files.js";
import { defaultFolder } from "./worlds.js";

const MAX_ARCHIVE = 100_000_000, MAX_CONTENT = 400_000_000;

export interface Link { owner: string; repo: string; ref: string; folder: string }
/** Either the world, or the ones to choose from. */
export type Downloaded = { root: string } | { worlds: { folder: string; name: string }[] };

export function parseLink(link: unknown): Link {
  const text = String(link ?? "").trim(), m = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:\/(?:tree|blob)\/([^/?#]+)(?:\/([^?#]*))?)?\/?(?:[?#].*)?$/i.exec(text);
  if (!m) throw new LoreError("Paste the address of a public repo on GitHub, such as https://github.com/name/repo. For another site, download the files there, then use Open existing world.");
  const decode = (s = "") => { try { return decodeURIComponent(s); } catch { return s; } };
  return { owner: m[1]!, repo: m[2]!, ref: decode(m[3]) || "HEAD", folder: decode(m[4]).replace(/\/+$/, "").replace(/(^|\/)world\.yaml$/, "") };
}

/** The files of a tar archive. Links and the rest are left out. */
export function readTar(tar: Buffer): Map<string, Buffer> {
  const files = new Map<string, Buffer>();
  let longPath: string | undefined;
  for (let at = 0; at + 512 <= tar.length && tar[at] !== 0;) {
    const text = (from: number, length: number) => { const part = tar.subarray(at + from, at + from + length), end = part.indexOf(0); return part.subarray(0, end < 0 ? length : end).toString("utf8"); };
    const size = parseInt(text(124, 12), 8), type = text(156, 1) || "0", start = at + 512;
    if (!Number.isInteger(size) || size < 0 || start + size > tar.length) throw new LoreError("The files of this repo arrived damaged. Try again.");
    const content = tar.subarray(start, start + size);
    if (type === "x") {
      // Lines "<length> <key>=<value>", counted in bytes.
      for (let i = 0; i < content.length;) {
        const length = parseInt(content.subarray(i, i + 12).toString("latin1"), 10);
        if (!(length > 0)) break;
        const pair = /^\d+ path=([\s\S]*)\n$/.exec(content.subarray(i, i + length).toString("utf8"));
        if (pair) longPath = pair[1];
        i += length;
      }
    } else if (type !== "g") {
      const prefix = text(345, 155);
      if (type === "0") files.set(longPath ?? (prefix ? `${prefix}/` : "") + text(0, 100), content);
      longPath = undefined;
    }
    at = start + Math.ceil(size / 512) * 512;
  }
  return files;
}

async function fetchArchive({ owner, repo, ref }: Link, base: string): Promise<Buffer> {
  let res: Response;
  try { res = await fetch(`${base}/${owner}/${repo}/tar.gz/${encodeURIComponent(ref)}`, { signal: AbortSignal.timeout(120_000) }); }
  catch { throw new LoreError("GitHub cannot be reached. Check your connection."); }
  if (res.status === 404) throw new LoreError("GitHub has no public repo at this address. If it is private, its owner can add you to it, but this works only with public ones.");
  if (!res.ok || !res.body) throw new LoreError(`GitHub answered with error ${res.status}. Try again later.`);
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of res.body) {
    size += part.length;
    if (size > MAX_ARCHIVE) throw new LoreError("This repo is too large.");
    parts.push(part);
  }
  try { return gunzipSync(Buffer.concat(parts), { maxOutputLength: MAX_CONTENT }); }
  catch { throw new LoreError("The files of this repo arrived damaged, or are too large."); }
}

/** The name of a world.yaml that nobody has checked yet. */
function nameIn(settings: Buffer, otherwise: string): string {
  try { const name = parse(settings.toString("utf8"), { maxAliasCount: 0 })?.name; return typeof name === "string" && name.trim() ? name.trim() : otherwise; }
  catch { return otherwise; }
}

/** Without `folder`, and with several worlds in the repo, gives their list. */
export async function downloadWorld(link: unknown, folder?: string, into = defaultFolder(), base = "https://codeload.github.com"): Promise<Downloaded> {
  const from = parseLink(link), files = new Map<string, Buffer>();
  // The archive has everything in one folder, named after the repo.
  for (const [path, content] of readTar(await fetchArchive(from, base))) files.set(path.slice(path.indexOf("/") + 1), content);
  const asked = folder ?? from.folder;
  const worlds = [...files.keys()].filter((p) => basename(p) === "world.yaml").map((p) => (dirname(p) === "." ? "" : dirname(p)))
    .filter((dir) => [...files.keys()].some((p) => p.startsWith(`${dir && `${dir}/`}world/`) && p.endsWith(".md")))
    .filter((dir) => (folder === undefined ? asked === "" || dir === asked || dir.startsWith(`${asked}/`) : dir === folder))
    .map((dir) => ({ folder: dir, name: nameIn(files.get(dir ? `${dir}/world.yaml` : "world.yaml")!, basename(dir) || from.repo) }))
    .sort((a, b) => a.name.localeCompare(b.name));
  if (!worlds.length) throw new LoreError("There is no world in this repo. A world has a file world.yaml and a folder world, as Lore Builder publishes them.");
  if (worlds.length > 1) return { worlds };

  const [world] = worlds, start = world!.folder && `${world!.folder}/`, name = folderName(world!.name) || "World";
  let root = join(into, name);
  for (let n = 2; existsSync(root) && readdirSync(root).length; n++) root = join(into, `${name} ${n}`);
  const partial = `${root}.partial`;
  rmSync(partial, { recursive: true, force: true });
  mkdirSync(partial, { recursive: true });
  for (const [path, content] of files) {
    const inside = path.startsWith(start) ? path.slice(start.length) : "";
    if (isWorldFile(inside)) writeAtomic(join(partial, ...inside.split("/")), content);
  }
  if (existsSync(root)) rmSync(root, { recursive: true }); // empty
  renameSync(partial, root); // last: an interrupted download never looks complete
  return { root: new Universe(root).root };
}
