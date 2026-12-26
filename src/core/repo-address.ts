/** The addresses of git repos, as a person types or pastes them. */
import { isAbsolute } from "node:path";
import { LoreError } from "./card.js";

const HOSTS = /^(github\.com|gitlab\.com|codeberg\.org|bitbucket\.org)$/i;

/** Checks an address, and gives the one that git gets. Empty when there is none. */
export function checkRepo(address: unknown): string {
  let text = typeof address === "string" ? address.trim() : "";
  if (!text) return "";
  // The address of a page of the repo, copied from the browser.
  text = text.replace(/^(?=github\.com\/)/i, "https://").replace(/^(https:\/\/github\.com\/[^/\s?#]+\/[^/\s?#]+)[/?#].*$/i, "$1").replace(/(?<=[^/:])\/+$/, "");
  if (/[\s\0]/.test(text) && !isAbsolute(text)) throw new LoreError("The address of a repo has no space. Copy it again.");
  if (/^https?:\/\//i.test(text)) {
    let url: URL;
    try { url = new URL(text); } catch { throw new LoreError(`"${text}" is not the address of a repo.`); }
    if (url.password || (url.username && HOSTS.test(url.hostname))) throw new LoreError("Remove the name and the password or token from the address: git keeps them by itself.");
    if (url.pathname.length < 2) throw new LoreError(`"${text}" is the address of a site, not of a repo.`);
    return text;
  }
  // Nothing else: some addresses make git run a command.
  if (/^ssh:\/\/[\w.@:[\]-]+\/\S+$/i.test(text) && !/^ssh:\/\/-/i.test(text)) return text;
  if (/^[\w.][\w.-]*@[\w.][\w.-]*:[^\s-]\S*$/.test(text)) return text;
  if (isAbsolute(text)) return text;
  throw new LoreError(`"${text}" is not the address of a repo. It looks like https://github.com/name/repo or git@github.com:name/repo.git`);
}

/** Where anyone would read this repo on the web, or undefined if it cannot be told. */
export function webAddress(repo: string): string | undefined {
  if (/^https?:\/\//i.test(repo)) return repo;
  const m = /^(?:ssh:\/\/)?(?:[^@/]+@)?([\w.-]+)(?::\d+)?[:/](.+)$/i.exec(repo);
  return m && !isAbsolute(repo) && HOSTS.test(m[1]!) ? `https://${m[1]}/${m[2]!.replace(/^\/+/, "")}` : undefined;
}
