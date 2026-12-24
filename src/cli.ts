#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { LoreError } from "./core/card.js";
import { build } from "./core/export.js";
import { idProblems } from "./core/ids.js";
import { importJson } from "./core/import.js";
import { lint, showProblem } from "./core/lint.js";
import { simulate } from "./core/sim.js";
import { Universe } from "./core/universe.js";
import { serve } from "./server.js";

const HELP = `lore - manage a JanitorAI lorebook as files

  lore start  [<universe>] [--no-open]           open the editor in the browser, on "My lorebook"
                                                 in your home folder unless another one is given
  lore edit   <universe> [--port 4545]           start the local web editor
  lore check  <universe>                         consistency checks
  lore build  <universe> [--accept-ids]          cards -> dist/lorebook.json
  lore sim    <universe> "a message" | -f txt    which entries trigger?
  lore import <universe> export.json [--accept-ids]

<universe> is the folder that contains world/.`;

function open(dir: string | undefined, mustExist = true): Universe {
  if (!dir) throw new LoreError(HELP);
  const universe = new Universe(dir);
  if (!existsSync(mustExist ? universe.world : universe.root)) {
    throw new LoreError(mustExist ? `No world/ folder in ${universe.root}` : `Folder not found: ${universe.root}`);
  }
  return universe;
}

function readInput(path: string): string {
  if (!existsSync(path)) throw new LoreError(`File not found: ${path}`);
  return readFileSync(path, "utf8").replace(/^\uFEFF/, "");
}

const printErrors = (errors: string[]) => { for (const e of errors) console.log("ERROR " + e); };

function main(): number {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      "accept-ids": { type: "boolean", default: false },
      file: { type: "string", short: "f" },
      port: { type: "string", default: "4545" },
      "no-open": { type: "boolean", default: false },
      help: { type: "boolean", short: "h" },
    },
  });
  const [command, dir, ...rest] = positionals;
  const acceptIds = values["accept-ids"];
  if (values.help || !command) { console.log(HELP); return 0; }

  switch (command) {
    case "start":
    case "edit": {
      const port = Number(values.port);
      if (!Number.isInteger(port) || port < 0 || port > 65535) throw new LoreError(`Invalid port: ${values.port}`);
      if (command === "edit") serve(open(dir), port);
      else {
        const universe = new Universe(dir ?? join(homedir(), "My lorebook"));
        mkdirSync(universe.world, { recursive: true });
        serve(universe, port, { openBrowser: !values["no-open"], tryNextPorts: true });
      }
      return 0;
    }
    case "check": {
      const universe = open(dir);
      const { cards, invalid } = universe.load();
      const { changed, gone } = idProblems(cards, universe.knownIds());
      const problems = [...lint(cards, universe.config()), ...changed, ...gone];
      const errors = [...invalid.map((i) => `${i.path}: ${i.message}`),
        ...problems.filter((p) => p.level === "error").map(showProblem)];
      const warnings = problems.filter((p) => p.level === "warning").map(showProblem);
      printErrors(errors);
      for (const w of warnings) console.log("warning " + w);
      console.log(`\n${errors.length} error(s), ${warnings.length} warning(s)`);
      return errors.length ? 1 : 0;
    }
    case "build": {
      const universe = open(dir);
      const r = build(universe, acceptIds);
      if (!r.json) {
        printErrors([...r.errors, ...r.idErrors].map(showProblem));
        if (r.idErrors.length) console.log(`If these id changes are intended: lore build ${dir} --accept-ids`);
        return 1;
      }
      console.log(`${r.count} entries -> ${universe.out} (~${r.tokens} tokens in total)`);
      if (r.withoutId.length) {
        console.log(`${r.withoutId.length} new card(s) without an id: ${r.withoutId.join(", ")}`);
        console.log(`Upload the JSON to JanitorAI, download it again, then: lore import ${dir} export.json`);
      }
      return 0;
    }
    case "sim": {
      const text = values.file ? readInput(values.file) : rest.join(" ");
      if (!text.trim()) throw new LoreError('Give a text: lore sim <universe> "a message"');
      const { hits, total } = simulate(text, open(dir).loadAll());
      for (const h of hits) {
        const blocked = h.triggered ? "" : `  (secondary keys found: ${h.secondary.join(", ") || "none"})`;
        console.log(`${h.triggered ? "OK     " : "BLOCKED"} ${h.name.padEnd(22)} ~${String(h.tokens).padStart(4)} tokens  `
          + `via ${h.keys.join(", ") || "constant"}${blocked}`);
      }
      console.log(`\nTotal injected: ~${total} tokens`);
      return 0;
    }
    case "import": {
      if (!rest[0]) throw new LoreError("Give the JSON to import: lore import <universe> export.json");
      let data: unknown;
      try { data = JSON.parse(readInput(rest[0])); }
      catch (e) { throw e instanceof SyntaxError ? new LoreError(`${rest[0]}: invalid JSON (${e.message})`) : e; }
      const r = importJson(open(dir, false), data, acceptIds);
      if (r.errors.length) {
        printErrors(r.errors);
        if (r.needsAcceptIds) console.log(`If these id changes are intended: lore import ${dir} ${rest[0]} --accept-ids`);
        console.log("Import cancelled, no card was changed.");
        return 1;
      }
      for (const m of r.messages) console.log(m);
      console.log(`${r.updated} card(s) updated, ${r.created} new in world/_inbox (to be sorted).`);
      return 0;
    }
    default: throw new LoreError(`Unknown command: ${command}\n\n${HELP}`);
  }
}

try { process.exitCode = main(); }
catch (e) {
  const badArgs = (e as { code?: string }).code?.startsWith("ERR_PARSE_ARGS");
  if (!(e instanceof LoreError) && !badArgs) throw e;
  console.error((e as Error).message);
  process.exitCode = 1;
}
