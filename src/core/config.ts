/** The settings of the tool on this computer: config.yaml, in the folder of settings-folder.ts. They are not part of a world. */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { BlockList, isIP } from "node:net";
import { networkInterfaces } from "node:os";
import { isMap, isScalar, isSeq, parse, parseDocument, type Scalar, stringify } from "yaml";
import { LoreError, sameValue } from "./card.js";
import { checkRepo } from "./repo-address.js";
import { Universe, writeAtomic } from "./universe.js";

export interface Config {
  /** The limit for a card, in tokens, in the worlds that do not have their own. */
  max_tokens: number;
  listen: boolean;
  address: string;
  port: number;
  /** IP addresses and ranges. */
  whitelist: string[];
  /** Other names the editor can be opened under, in lower case. */
  hosts: string[];
  /** The git repo where worlds are published, unless they have their own. Empty: none. */
  git_repo: string;
}

export const DEFAULTS: Config = { max_tokens: Universe.defaultMaxTokens, listen: false, address: "0.0.0.0", port: 4545, whitelist: [], hosts: [], git_repo: "" };

export const TEMPLATE = `# The settings of Lore Builder. Start it again after a change.

# Warn when a card is longer than this (estimate: 4 characters = 1 token), and ask AI to stay under it.
# A world can have its own limit: max_tokens in its world.yaml, or World settings in the editor.
max_tokens: ${DEFAULTS.max_tokens}

# false: only this computer can open the editor.
# true: the devices of the whitelist can open it too.
listen: ${DEFAULTS.listen}

# Where to listen when listen is true. 0.0.0.0 means every network this computer is on.
address: ${DEFAULTS.address}

port: ${DEFAULTS.port}

# The devices that can open the editor, one per line, without the # in front.
# A device that is refused sees its own address on its screen.
# Each of them can change and delete your worlds: only add devices you trust.
whitelist:
#  - 192.168.1.20
#  - 192.168.1.0/24    # all those from 192.168.1.0 to 192.168.1.255

# Only for a tunnel or a proxy: the names it gives to the editor.
# Through a tunnel, every visitor looks like this computer, so the whitelist stops nobody:
# the tunnel must ask for a login, or anyone on the internet can change and delete your worlds.
hosts:
#  - lore.example.com

# Optional: the git repo where your worlds are published, each in its own folder.
# A world can have its own repo instead: World settings in the editor.
# For example https://github.com/name/repo or git@github.com:name/repo.git
git_repo:
`;

const plain = (ip: string) => ip.replace(/^::ffff:(?=\d+\.)/i, "");
const family = (ip: string) => isIP(ip) === 6 ? "ipv6" : "ipv4";

function addTo(list: BlockList, item: string) {
  const [ip = "", bits, ...more] = item.split("/"), kind = isIP(ip);
  if (!kind || more.length || (bits !== undefined && !(/^\d+$/.test(bits) && Number(bits) <= (kind === 6 ? 128 : 32)))) {
    throw new LoreError(`whitelist: "${item}" is not an address like 192.168.1.20 or a range like 192.168.1.0/24`);
  }
  if (bits === undefined) list.addAddress(ip, family(ip));
  else list.addSubnet(ip, Number(bits), family(ip));
}

/** Tells whether a device can open the editor. This computer always can. */
export function deviceFilter(config: Config): (remote: string | undefined, local: string | undefined) => boolean {
  const allowed = new BlockList();
  addTo(allowed, "127.0.0.0/8");
  addTo(allowed, "::1");
  if (config.listen) for (const item of config.whitelist) addTo(allowed, item);
  return (remote, local) => {
    if (!remote) return false;
    const ip = plain(remote);
    return remote === local || (isIP(ip) !== 0 && allowed.check(ip, family(ip)));
  };
}

/** Reads the settings. An unknown one is reported in `warnings`. */
export function parseConfig(text: string): { config: Config; warnings: string[] } {
  let data: unknown;
  try { data = parse(text.replace(/^﻿/, "")) ?? {}; }
  catch (e) { throw new LoreError((e as Error).message); }
  if (typeof data !== "object" || Array.isArray(data)) throw new LoreError("it has no settings");
  // A setting left empty has its default value.
  const given = Object.fromEntries(Object.entries(data as object).filter(([, v]) => v !== null));
  const config = { ...DEFAULTS, ...given } as Config;
  if (!Number.isInteger(config.max_tokens) || config.max_tokens < 1) throw new LoreError("max_tokens must be a whole number above 0");
  if (typeof config.listen !== "boolean") throw new LoreError("listen must be true or false");
  if (typeof config.address !== "string" || !isIP(config.address)) throw new LoreError("address must be an IP address of this computer, or 0.0.0.0");
  if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535) throw new LoreError("port must be a number from 1 to 65535");
  for (const key of ["whitelist", "hosts"] as const) {
    if (!Array.isArray(config[key]) || !config[key].every((v) => typeof v === "string")) throw new LoreError(`${key} must be a list, with one "- " line for each`);
  }
  config.git_repo = checkRepo(config.git_repo);
  config.hosts = config.hosts.map((h) => h.toLowerCase());
  const wrong = config.hosts.find((h) => !/^[a-z0-9._-]+$/.test(h));
  if (wrong !== undefined) throw new LoreError(`hosts: "${wrong}" must be a name only, like lore.example.com`);
  deviceFilter({ ...config, listen: true }); // refuses a wrong whitelist
  return { config, warnings: Object.keys(given).filter((k) => !Object.hasOwn(DEFAULTS, k)).map((k) => `unknown setting "${k}"`) };
}

/** Reads the settings from a file, which is created with the default ones if it is missing. */
export function loadConfig(path: string): { config: Config; warnings: string[] } {
  if (!existsSync(path)) {
    try { writeFileSync(path, TEMPLATE, { flag: "wx" }); }
    catch { /* a folder one cannot write to: the default settings are enough */ }
    return { config: { ...DEFAULTS }, warnings: [] };
  }
  try { return parseConfig(readFileSync(path, "utf8")); }
  catch (e) { throw e instanceof LoreError ? new LoreError(`${path}: ${e.message}`) : e; }
}

const inYaml = (v: string | number | boolean) => typeof v !== "string" || /^\d+(\.\d+){3}(\/\d+)?$|^[a-z][\w-]*(\.[\w-]+)+$/.test(v) ? String(v) : JSON.stringify(v);

/** Changes one setting in the text of the file, and leaves every other line as it is. */
function withSetting(text: string, key: string, next: string | number | boolean | string[]): string {
  const { contents } = parseDocument(text), pair = isMap(contents) ? contents.items.find((p) => isScalar(p.key) && p.key.value === key) : undefined;
  const lines = (items: string[], indent = "  ") => items.map((item) => `${indent}- ${inYaml(item)}\n`).join("");
  const splice = (from: number, to: number, by: string) => text.slice(0, from) + by + text.slice(to);
  const lineOf = (at: number): [from: number, to: number] => {
    const end = text.indexOf("\n", at);
    return [text.lastIndexOf("\n", at - 1) + 1, end < 0 ? text.length : end + 1];
  };
  if (!pair) return `${text.trimEnd()}\n\n${key}:${Array.isArray(next) ? `\n${lines(next)}` : ` ${inYaml(next)}\n`}`;
  const value = pair.value, afterKey = (pair.key as Scalar).range![1] + 1, isEmpty = !value || (isScalar(value) && value.value === null);
  if (!Array.isArray(next)) return isEmpty ? splice(afterKey, afterKey, ` ${inYaml(next)}`) : splice((value as Scalar).range![0], (value as Scalar).range![1], inYaml(next));
  if (isSeq(value) && !value.flow) {
    const items = value.items as Scalar[], kept = items.filter((item) => next.includes(String(item.value)));
    const added = next.filter((item) => !kept.some((k) => k.value === item));
    const [from, end] = lineOf(items.at(-1)!.range![0]), indent = /^\s*/.exec(text.slice(from))![0];
    text = splice(end, end, `${text[end - 1] === "\n" ? "" : "\n"}${lines(added, indent)}`);
    for (const item of items.toReversed()) if (!kept.includes(item)) text = splice(...lineOf(item.range![0]), "");
    return text;
  }
  if (!isEmpty) return splice((value as Scalar).range![0], (value as Scalar).range![1], `[${next.map(inYaml).join(", ")}]`);
  const [, end] = lineOf(afterKey - 1);
  return splice(end, end, `${text[end - 1] === "\n" ? "" : "\n"}${lines(next)}`);
}

/** Changes the settings in the file. Its comments, and what this version does not know, are kept. */
export function saveConfig(path: string, changes: Partial<Config>): Config {
  let text = existsSync(path) ? readFileSync(path, "utf8").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n") : TEMPLATE;
  const now = parseConfig(text).config, given = Object.fromEntries(Object.entries(changes).filter(([, v]) => v !== undefined));
  const wanted = parseConfig(stringify({ ...now, ...given })).config; // refuses a wrong setting
  const own = Object.values(networkInterfaces()).flatMap((all) => all ?? []).map((a) => a.address);
  if (("listen" in given || "address" in given) && wanted.listen && !["0.0.0.0", "::", ...own].includes(wanted.address)) {
    throw new LoreError(`${wanted.address} is not an address of this computer. Use 0.0.0.0 for all its networks.`);
  }
  for (const key of Object.keys(DEFAULTS) as (keyof Config)[]) if (!sameValue(wanted[key], now[key])) text = withSetting(text, key, wanted[key]);
  // Better to refuse than to write something else than what was asked.
  let saved: Config | undefined;
  try { saved = parseConfig(text).config; } catch { /* see below */ }
  const sorted = (c: Config) => ({ ...c, whitelist: c.whitelist.toSorted(), hosts: c.hosts.toSorted() });
  if (!saved || !sameValue(sorted(saved), sorted(wanted))) throw new LoreError(`${path} is written in a way that cannot be changed from here. Edit it by hand.`);
  writeAtomic(path, text);
  return saved;
}
