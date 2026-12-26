/**
 * Publishes a world to a git repo, with the git of this computer. The world stays where it is, without a .git folder:
 * the tool has its own copy of the repo, and only reads and writes there the files of the world.
 * A repo can hold several worlds, one per folder, or only one, at its root.
 */
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { backUp } from "./backup.js";
import { compare, LoreError, parseCard, sameValue } from "./card.js";
import { git, type GitOptions } from "./git.js";
import { folderName } from "./names.js";
import { checkRepo, webAddress } from "./repo-address.js";
import { settingsFolder } from "./settings-folder.js";
import { type Universe, writeAtomic } from "./universe.js";
import { isBotFile, isDraftFile, isWorldFile, onDisk, worldFiles } from "./world-files.js";

export type Visibility = "public" | "private" | "unknown";

/** What is remembered about a world in a repo. */
interface Published {
  /** Its folder in the repo. Empty: at the root. */
  folder: string;
  /** The state of the repo that this world had last. */
  commit: string;
  bots: boolean; drafts: boolean; visibility: Visibility;
}
interface Known { /** Its own repo, instead of the one of the settings. */ repo?: string; published?: Record<string, Published> }

/** What the page chooses. Without a choice, the last one, or a careful one. */
export interface PublishOptions { folder?: string; bots?: boolean; drafts?: boolean; /** For the files that changed on both sides: take those of this computer. */ keepMine?: boolean }
export interface Change { path: string; kind: "added" | "changed" | "removed" }
export interface PublishPlan {
  repo: string;
  /** Where to see it on the web, if known. */
  web?: string;
  folder: string;
  /** Whether the folder can still be chosen: the world was never published to this repo. */
  isNew: boolean;
  visibility: Visibility;
  /** The name and email that go with the changes. */
  author: string;
  bots: boolean; drafts: boolean;
  /** How many this world has. */
  botCount: number; draftCount: number;
  /** What the repo gets, and what this computer gets from it. */
  outgoing: Change[]; incoming: Change[];
  /** The files that changed on both sides, in a way that cannot be put together. */
  conflicts: string[];
  /** Whether the folder has another world, or this one published from elsewhere: it would be replaced. */
  replaces: boolean;
  /** Identifies this plan, so that only what was shown is sent. */
  id: string;
}
export interface PublishResult { sent: number; received: number; /** The copy made before changing the world. */ backup?: string; web?: string }

/** The path of each file, from the folder of the world, with the id of its content in git. */
type Tree = Map<string, string>;

const isText = (path: string) => !path.endsWith(".png");

function changes(from: Tree, to: Tree): Change[] {
  return [...new Set([...from.keys(), ...to.keys()])].sort(compare).flatMap((path): Change[] => {
    const a = from.get(path), b = to.get(path);
    return a === b ? [] : [{ path, kind: a === undefined ? "added" : b === undefined ? "removed" : "changed" }];
  });
}

/** Whether anyone can read the repo: asks for it without signing in. */
export async function visibilityOf(repo: string): Promise<Visibility> {
  const web = webAddress(repo);
  if (!web) return "unknown";
  try {
    const res = await fetch(`${web.replace(/\/+$/, "")}/info/refs?service=git-upload-pack`, { signal: AbortSignal.timeout(10_000), headers: { "User-Agent": "git/lore-builder" } });
    await res.body?.cancel();
    if (res.ok && res.headers.get("content-type")?.includes("git-upload-pack")) return "public";
    return [401, 403, 404].includes(res.status) ? "private" : "unknown";
  } catch { return "unknown"; }
}

/** The repo of each world, and the copies of the repos, in the folder of the tool. Nothing of it is in the worlds, which are shared. */
export class Publisher {
  private readonly busy = new Set<string>();
  constructor(private readonly home = settingsFolder(), private readonly look = visibilityOf) {}

  private get file() { return join(this.home, "git.json"); }
  private read(): Record<string, Known> {
    try {
      const worlds = JSON.parse(readFileSync(this.file, "utf8"))?.worlds;
      return worlds && typeof worlds === "object" ? worlds : {};
    } catch { return {}; } // missing or damaged: every world is as if never published
  }
  private change(root: string, next: (known: Known) => Known | undefined) {
    const worlds = this.read(), known = next(worlds[root] ?? {});
    if (known) worlds[root] = known;
    else delete worlds[root];
    writeAtomic(this.file, JSON.stringify({ worlds }, null, 2) + "\n");
  }

  ownRepo(root: string): string { return this.read()[root]?.repo ?? ""; }
  setOwnRepo(root: string, repo: unknown) {
    const checked = checkRepo(repo);
    if (checked === this.ownRepo(root)) return;
    this.change(root, ({ repo: _, ...known }) => ({ ...known, ...(checked && { repo: checked }) }));
  }
  /** For a new world, in a folder where there was another one. */
  forget(root: string) { if (this.read()[root]) this.change(root, () => undefined); }

  /** What publishing would do now. Changes nothing in the world nor in the repo. */
  plan(universe: Universe, defaultRepo: string, options: PublishOptions = {}, signal?: AbortSignal): Promise<PublishPlan> {
    return this.with(universe, defaultRepo, async (copy) => (await prepare(copy, options, signal)).plan);
  }

  /** Does what a plan said. Refuses if something changed since. */
  publish(universe: Universe, defaultRepo: string, options: PublishOptions, id: string, note = ""): Promise<PublishResult> {
    return this.with(universe, defaultRepo, async (copy) => {
      const { plan, merged, local, tip, branch } = await prepare(copy, options);
      if (plan.id !== id) throw new LoreError("The world or the repo changed in the meantime. Look at what goes out again, then publish.");
      if (plan.conflicts.length) throw new LoreError("Some files changed on both sides. Nothing was sent.");
      // On Windows and Mac, two names can be the same file.
      const taken = plan.incoming.find((c) => c.kind === "added" && existsSync(onDisk(universe, c.path)));
      if (taken) throw new LoreError(`The repo has a new file with the name of one that is here: ${taken.path}. Rename one of them.`);
      // A card must not be lost if something fails half way, so it is all read first.
      const incoming = await Promise.all(plan.incoming.map(async ({ path }) => ({ path, content: merged.has(path) ? await copy.blob(merged.get(path)!) : undefined })));
      let commit = tip;
      if (plan.outgoing.length) {
        const tree = await copy.write(tip, plan.folder, merged);
        const message = String(note ?? "").trim() || `Update ${universe.name}`;
        commit = (await copy.git(["commit-tree", tree, ...(tip ? ["-p", tip] : []), "-F", "-"], { input: message + "\n" })).toString().trim();
        await copy.git(["push", "--quiet", copy.repo, `${commit}:refs/heads/${branch}`]);
      }
      let backup: string | undefined;
      if (incoming.length) {
        // Until it is noted below, the next time puts both sides together again: nothing is lost by stopping here.
        if (!sameValue([...await copy.hashes(universe, [...local.keys()])], [...local])) throw new LoreError("Your changes were sent, but the world changed in the meantime, so those of the repo were not brought here. Publish again to get them.");
        backup = backUp(universe);
        for (const { path, content } of incoming) {
          if (content) writeAtomic(onDisk(universe, path), content);
          else rmSync(onDisk(universe, path), { force: true });
        }
      }
      const { folder, bots, drafts, visibility } = plan;
      if (commit) this.change(universe.root, (known) => ({ ...known, published: { ...known.published, [copy.repo]: { folder, commit, bots, drafts, visibility } } }));
      return { sent: plan.outgoing.length, received: incoming.length, ...(backup && { backup }), ...(plan.web && { web: plan.web }) };
    });
  }

  private async with<T>(universe: Universe, defaultRepo: string, action: (copy: Copy) => Promise<T>): Promise<T> {
    const own = this.ownRepo(universe.root), repo = own || checkRepo(defaultRepo);
    if (!repo) throw new LoreError("Choose a git repo first, in Settings, Git.");
    if (this.busy.has(repo)) throw new LoreError("This repo is already in use. Try again in a moment.");
    this.busy.add(repo);
    try {
      const dir = join(this.home, "repos", `${createHash("sha256").update(repo).digest("hex").slice(0, 16)}.git`);
      if (!existsSync(join(dir, "HEAD"))) {
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        await git(["init", "--quiet", "--bare", dir]);
      }
      return await action(new Copy(dir, repo, universe, own !== "" && own !== defaultRepo, this.read()[universe.root]?.published?.[repo], this.look));
    } finally { this.busy.delete(repo); }
  }
}

/** The tool's copy of a repo. */
class Copy {
  constructor(
    private readonly dir: string, readonly repo: string, readonly universe: Universe,
    /** Whether the repo is only for this world, which is then at its root. */
    readonly isOwn: boolean,
    readonly known: Published | undefined, readonly look: (repo: string) => Promise<Visibility>,
  ) {}

  async git(args: string[], options: GitOptions = {}): Promise<Buffer> {
    return (await git(["--git-dir", this.dir, "-c", "user.useConfigOnly=true", "-c", "core.quotePath=false", "-c", "gc.auto=0", ...args], options)).out;
  }

  /** Gets the latest state of the repo. `tip` is empty for an empty repo. */
  async fetch(signal?: AbortSignal): Promise<{ branch: string; tip: string }> {
    const options = signal ? { signal } : {};
    const said = (await this.git(["ls-remote", "--symref", this.repo, "HEAD"], options)).toString();
    const branch = /^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(said)?.[1] ?? "main";
    const tip = /^([0-9a-f]{40,64})\tHEAD$/m.exec(said)?.[1] ?? "";
    if (!tip) {
      if ((await this.git(["ls-remote", "--heads", this.repo], options)).length) throw new LoreError("The main branch of this repo is missing. Choose its default branch in the settings of the repo.");
      return { branch, tip };
    }
    await this.git(["fetch", "--quiet", "--no-tags", this.repo, `+refs/heads/${branch}:refs/heads/copy`], options);
    return { branch, tip: (await this.git(["rev-parse", "refs/heads/copy"])).toString().trim() };
  }

  /** Whether the state that the world had last is still part of the repo. */
  async has(commit: string, tip: string) {
    const isKnown = (await git(["--git-dir", this.dir, "cat-file", "-e", `${commit}^{commit}`], { accept: () => true })).code === 0;
    return isKnown && (await git(["--git-dir", this.dir, "merge-base", "--is-ancestor", commit, tip], { accept: (c) => c < 2 })).code === 0;
  }

  /** The files of the world in a state of the repo. */
  async tree(commit: string, folder: string): Promise<Tree> {
    const tree: Tree = new Map(), start = folder && `${folder}/`;
    if (!commit) return tree;
    for (const line of (await this.git(["ls-tree", "-r", "-z", commit])).toString().split("\0")) {
      const m = /^100\d{3} blob ([0-9a-f]+)\t([\s\S]+)$/.exec(line);
      if (m && m[2]!.startsWith(start) && isWorldFile(m[2]!.slice(start.length))) tree.set(m[2]!.slice(start.length), m[1]!);
    }
    return tree;
  }

  /** Copies files of the world, as they are, and gives the id of their content. */
  async hashes(universe: Universe, paths: string[]): Promise<Tree> {
    const there = paths.filter((p) => existsSync(onDisk(universe, p)));
    if (!there.length) return new Map();
    const ids = (await this.git(["hash-object", "-w", "--no-filters", "--stdin-paths"], { input: there.map((p) => onDisk(universe, p) + "\n").join("") })).toString().trim().split("\n");
    return new Map(there.map((p, i) => [p, ids[i]!]));
  }

  blob(id: string) { return this.git(["cat-file", "blob", id]); }

  /** Puts both sides of a text together. Undefined if the same lines changed. */
  async mergeTexts(base: string, mine: string, theirs: string): Promise<{ id: string; text: string } | undefined> {
    const work = join(this.dir, `merge-${randomUUID()}`);
    try {
      const files = await Promise.all([mine, base, theirs].map(async (id, i) => {
        const file = join(work, String(i));
        writeAtomic(file, id ? await this.blob(id) : "");
        return file;
      }));
      const { code, out } = await git(["merge-file", "-p", ...files], { accept: () => true });
      if (code !== 0) return undefined;
      return { id: (await this.git(["hash-object", "-w", "--no-filters", "--stdin"], { input: out })).toString().trim(), text: out.toString("utf8") };
    } finally { rmSync(work, { recursive: true, force: true }); }
  }

  /** The repo as in `tip`, with these files for the world. Everything else in it stays. */
  async write(tip: string, folder: string, files: Tree): Promise<string> {
    const index = join(this.dir, `index-${randomUUID()}`), env = { GIT_INDEX_FILE: index }, start = folder && `${folder}/`;
    try {
      await this.git(["read-tree", ...(tip ? [tip] : ["--empty"])], { env });
      const gone = [...(await this.tree(tip, folder)).keys()].filter((p) => !files.has(p)).map((p) => `0 ${"0".repeat(40)}\t${start}${p}\0`);
      const kept = [...files].map(([p, id]) => `100644 ${id}\t${start}${p}\0`);
      await this.git(["update-index", "-z", "--add", "--replace", "--index-info"], { env, input: [...gone, ...kept].join("") });
      return (await this.git(["write-tree"], { env })).toString().trim();
    } finally { rmSync(index, { force: true }); }
  }
}

function checkFolder(folder: string): string {
  if (!folder || folder !== folderName(folder) || folder.startsWith("-")) throw new LoreError("Give the folder a simple name, without / or other signs.");
  return folder;
}

async function prepare(copy: Copy, options: PublishOptions, signal?: AbortSignal) {
  const { universe, repo, known } = copy;
  universe.loadAll(); // refuses unreadable cards
  const [{ branch, tip }, visibility, author] = await Promise.all([copy.fetch(signal), copy.look(repo), authorOf(copy)]);
  const isNew = !known || !tip || !await copy.has(known.commit, tip);
  const folder = copy.isOwn ? "" : isNew ? checkFolder(options.folder?.trim() || known?.folder || folderName(universe.name)) : known.folder;

  const files = worldFiles(universe);
  const bots = options.bots ?? known?.bots ?? true;
  // What was chosen for a private repo does not hold once it is public.
  const drafts = options.drafts ?? (known && known.visibility === visibility ? known.drafts : visibility === "private");
  const isLeftOut = (p: string) => (!bots && isBotFile(p)) || (!drafts && isDraftFile(p));
  const local = await copy.hashes(universe, files.filter((p) => !isLeftOut(p)));
  const remote = await copy.tree(tip, folder), base = isNew ? remote : await copy.tree(known.commit, folder);

  const merged: Tree = new Map(), conflicts: string[] = [];
  for (const path of new Set([...local.keys(), ...remote.keys()])) {
    if (isLeftOut(path)) continue; // out of the repo too, and what is here is not touched
    const mine = local.get(path), theirs = remote.get(path), before = base.get(path);
    let result = mine;
    if (mine !== theirs && theirs !== before) { // changed there
      if (mine === before) result = theirs;
      else {
        const both = mine && theirs && isText(path) ? await copy.mergeTexts(before ?? "", mine, theirs) : undefined;
        if (both && isReadable(path, both.text)) result = both.id;
        else if (!options.keepMine) { conflicts.push(path); continue; }
      }
    }
    if (result) merged.set(path, result);
  }
  const incoming = conflicts.length ? [] : changes(local, merged), outgoing = conflicts.length ? [] : changes(remote, merged);
  const web = webAddress(repo)?.replace(/\.git$/, "");
  const plan: Omit<PublishPlan, "id"> = {
    repo, ...(web && { web }), folder, isNew, visibility, author, bots, drafts,
    botCount: files.filter((p) => /^bots\/.+\.yaml$/.test(p)).length, draftCount: files.filter(isDraftFile).length,
    outgoing, incoming, conflicts: conflicts.sort(compare), replaces: isNew && remote.size > 0 && outgoing.length > 0,
  };
  const id = createHash("sha256").update(JSON.stringify([plan, tip, [...merged]])).digest("hex").slice(0, 16);
  return { plan: { ...plan, id }, merged, local, tip, branch };
}

/** Two changes that git puts together can still make a card that nobody can read. */
function isReadable(path: string, text: string): boolean {
  if (!path.endsWith(".md")) return true;
  try { parseCard(path.replace(/^world\//, ""), text); return true; } catch { return false; }
}

async function authorOf(copy: Copy): Promise<string> {
  const said = await copy.git(["var", "GIT_AUTHOR_IDENT"]).catch((e) => {
    if (!/auto-detection|tell me who you are|ident/i.test(e.message)) throw e;
    throw new LoreError('Git does not know your name yet. In a terminal, once: git config --global user.name "Your name", then git config --global user.email "you@example.com". Anyone who can read the repo sees them. GitHub gives an address that hides yours, in its settings, under Emails.');
  });
  return said.toString().trim().replace(/ \d+ [+-]\d{4}$/, "");
}
