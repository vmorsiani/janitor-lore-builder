#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { LoreError } from "./core/card.js";
import { loadConfig } from "./core/config.js";
import { build } from "./core/export.js";
import { idProblems } from "./core/ids.js";
import { importJson } from "./core/import.js";
import { lint, showProblem } from "./core/lint.js";
import { buildSillyTavern } from "./core/sillytavern.js";
import { simulate } from "./core/sim.js";
import { Universe } from "./core/universe.js";
import { upgrade } from "./core/upgrade.js";
import { start } from "./server.js";

const HELP = `lore - manage a JanitorAI lorebook as files

  lore start  [<world>] [--port 4545] [--no-open]   open the editor in the browser
              [--config config.yaml]              its settings, such as the devices that can open it
  lore check  <world>                               consistency checks
  lore build  <world> [--accept-ids]                cards -> dist/lorebook.json
  lore build  <world> --for sillytavern [--chain]   cards -> dist/sillytavern/
  lore sim    <world> "a message" | -f txt          which entries trigger?
  lore import <world> export.json [--accept-ids] [--keep local|online] [--skip-trashed]

--chain lets the text of a card trigger other cards in SillyTavern.
<world> is the folder that contains world.yaml. The editor can create one.`;

function open(dir: string | undefined): Universe {
  if (!dir) throw new LoreError(HELP);
  const universe = new Universe(dir);
  if (!universe.exists()) throw new LoreError(`${universe.root} is not a world: it has no world.yaml. Open it in the editor to add one.`);
  const backup = upgrade(universe);
  if (backup) console.log(`This world was converted: any card can now contain others. Copy from before: ${backup}\n`);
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
      for: { type: "string", default: "janitorai" },
      chain: { type: "boolean", default: false },
      keep: { type: "string" },
      "skip-trashed": { type: "boolean", default: false },
      file: { type: "string", short: "f" },
      port: { type: "string" },
      // The start scripts give the one next to them.
      config: { type: "string", default: fileURLToPath(new URL("../config.yaml", import.meta.url)) },
      "no-open": { type: "boolean", default: false },
      help: { type: "boolean", short: "h" },
    },
  });
  const [command, dir, ...rest] = positionals;
  const acceptIds = values["accept-ids"];
  if (values.help || !command) { console.log(HELP); return 0; }

  switch (command) {
    case "start": {
      const { config, warnings } = loadConfig(values.config);
      for (const w of warnings) console.log(`warning ${values.config}: ${w}`);
      const port = values.port === undefined ? config.port : Number(values.port);
      if (!Number.isInteger(port) || port < 0 || port > 65535) throw new LoreError(`Invalid port: ${values.port}`);
      start(dir === undefined ? undefined : open(dir), config, port, !values["no-open"], { configFile: values.config });
      return 0;
    }
    case "check": {
      const universe = open(dir);
      const { cards, invalid } = universe.load();
      const { changed, gone } = idProblems(cards, universe.knownIds(), invalid.map((i) => i.path));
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
      const target = values.for.toLowerCase();
      if (target !== "janitorai" && target !== "sillytavern") throw new LoreError("--for must be janitorai or sillytavern");
      if (values.chain && target !== "sillytavern") throw new LoreError("--chain only works with --for sillytavern");
      const universe = open(dir);
      if (target === "sillytavern") {
        const r = buildSillyTavern(universe, values.chain);
        if (!r.json) { printErrors(r.errors.map(showProblem)); return 1; }
        console.log(`${r.count} entries -> ${r.out} (~${r.tokens} tokens in total)`);
        for (const n of r.notKept) console.log(`not kept: ${n.path}: ${n.message}`);
        for (const p of r.pronouns) console.log(`JanitorAI pronouns: ${p.name}: ${p.macros.join(", ")}`);
        if (r.pronouns.length) {
          console.log("SillyTavern only replaces them with the extension https://github.com/SillyTavern/SillyTavern-Pronouns,"
            + " its JanitorAI compatibility macros and SillyTavern's Experimental Macro Engine turned on.");
        }
        return 0;
      }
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
      if (!text.trim()) throw new LoreError('Give a text: lore sim <world> "a message"');
      const { hits, total } = simulate(text, open(dir).loadAll());
      for (const h of hits) {
        const blocked = h.triggered ? "" : `  (secondary keys found: ${h.secondary.join(", ") || "none"})`;
        console.log(`${h.triggered ? "OK     " : "BLOCKED"} ${h.name.padEnd(22)} ~${String(h.tokens).padStart(4)} tokens  `
          + `via ${h.keys.join(", ") || "constant"}${blocked}${h.scripted ? "  (its script is not simulated)" : ""}`);
      }
      console.log(`\nTotal injected: ~${total} tokens`);
      return 0;
    }
    case "import": {
      if (!rest[0]) throw new LoreError("Give the JSON to import: lore import <world> export.json");
      let data: unknown;
      try { data = JSON.parse(readInput(rest[0])); }
      catch (e) { throw e instanceof SyntaxError ? new LoreError(`${rest[0]}: invalid JSON (${e.message})`) : e; }
      const { keep } = values;
      if (keep !== undefined && keep !== "local" && keep !== "online") throw new LoreError("--keep must be local or online");
      const r = importJson(open(dir), data, { acceptIds, keep, skipTrashed: values["skip-trashed"] });
      if (r.trashed.length) {
        console.log(`These entries are in the trash can: ${r.trashed.map((t) => t.name).join(", ")}`);
        console.log("Nothing was imported. Restore them in the editor, or leave them there with --skip-trashed.");
        return 1;
      }
      if (r.conflicts.length) {
        for (const c of r.conflicts) console.log(`${c.path}: ${c.field} changed on both sides${c.note ? `. ${c.note}` : ""}\n  local:  ${c.local}\n  online: ${c.online}`);
        console.log("\nNothing was imported. Choose with --keep local or --keep online, or one by one in the editor.");
        return 1;
      }
      if (r.errors.length) {
        printErrors(r.errors);
        if (r.needsAcceptIds) console.log(`If these id changes are intended: lore import ${dir} ${rest[0]} --accept-ids`);
        console.log("Import cancelled, no card was changed.");
        return 1;
      }
      for (const m of r.messages) console.log(m);
      console.log(`${r.updated} card(s) updated, ${r.created} new${r.toSort ? `, ${r.toSort} of them in world/_inbox (to be sorted)` : ""}.`);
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
