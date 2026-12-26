/** Runs the git installed on this computer, with the sign-in it already has. This tool never sees a password or a token. */
import { spawn } from "node:child_process";
import { LoreError } from "./card.js";

/** Long enough to answer a window that asks to sign in. */
const TIMEOUT = 180_000;

export class GitError extends LoreError {}

export interface GitOptions { cwd?: string; input?: string | Uint8Array; env?: Record<string, string>; signal?: AbortSignal; /** Exit codes that are an answer, not an error. */ accept?: (code: number) => boolean }
export interface GitResult { code: number; out: Buffer }

/** What went wrong, for someone who does not know the messages of git. */
function explain(error: string): string {
  const said = error.split("\n").map((l) => l.trim()).filter((l) => l && !/^(hint|warning):/i.test(l)).slice(-4).join("\n") || "no message";
  const help = /could not read (Username|Password)|Authentication failed|Permission denied|access denied|\b40[13]\b|Host key verification failed/i.test(error)
    ? "Git could not sign in to this repo, or your account cannot change it. In a terminal, try git ls-remote with this address: once it works there, it works here."
    : /Repository not found|does not appear to be a git repository|not found|does not exist/i.test(error) ? "This repo was not found. Check its address, and that your account can open it."
    : /Could not resolve host|unable to access|Connection (refused|timed out)|Network is unreachable/i.test(error) ? "The repo cannot be reached. Check your connection, and its address."
    : /non-fast-forward|fetch first|stale info|cannot lock ref/i.test(error) ? "The repo has just changed. Try again."
    : /protected branch|GH00\d|declined/i.test(error) ? "The repo refused the changes."
    : "Git reported an error.";
  return `${help}\nGit says: ${said}`;
}

export function git(args: string[], { cwd, input, env, signal, accept = (c) => c === 0 }: GitOptions = {}): Promise<GitResult> {
  return new Promise((done, fail) => {
    const isWindows = process.platform === "win32";
    // Without a terminal, git and ssh fail instead of waiting for a password that nobody sees them ask.
    const child = spawn("git", args, {
      ...(cwd && { cwd }), windowsHide: true, detached: !isWindows, stdio: ["pipe", "pipe", "pipe"],
      env: { ...withoutRepo(process.env), GIT_TERMINAL_PROMPT: "0", GIT_ALLOW_PROTOCOL: "https:http:ssh:file", LC_ALL: "C", ...env },
    });
    const out: Buffer[] = [], errors: Buffer[] = [];
    const stop = () => {
      try { if (isWindows || !child.pid) child.kill(); else process.kill(-child.pid); } catch { /* it has just ended */ }
    };
    let isLate = false;
    const timer = setTimeout(() => { isLate = true; stop(); }, TIMEOUT);
    signal?.addEventListener("abort", stop, { once: true });
    child.stdout.on("data", (d) => out.push(d));
    child.stderr.on("data", (d) => errors.push(d));
    child.stdin.on("error", () => {}); // it ended before reading everything: its exit code tells
    child.on("error", (e: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      fail(e.code === "ENOENT" ? new GitError("Git is not installed on this computer, or cannot be found. Install it from https://git-scm.com, then start Lore Builder again.") : e);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
      if (signal?.aborted) return fail(new GitError("Stopped."));
      if (isLate) return fail(new GitError("Git took too long to answer. If it waits for a sign-in, sign in from a terminal first."));
      if (code === null || !accept(code)) return fail(new GitError(explain(Buffer.concat(errors).toString("utf8"))));
      done({ code, out: Buffer.concat(out) });
    });
    child.stdin.end(input ?? "");
  });
}

/** When this tool is itself started by git, or in a shell set up for another repo. */
const withoutRepo = (env: NodeJS.ProcessEnv) => Object.fromEntries(Object.entries(env)
  .filter(([k]) => !["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_NAMESPACE", "GIT_PREFIX", "GIT_COMMON_DIR"].includes(k.toUpperCase())));
