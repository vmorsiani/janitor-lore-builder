/** Where the tool keeps its own files, away from the worlds and from its program: an update must not lose them. */
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { TEMPLATE } from "./config.js";

export const settingsFolder = () => join(homedir(), ".lore-builder");

/** Before 0.3, these were directly in the home folder. */
const OLD: Record<string, string> = { ".lore-builder.json": "recent.json", ".lore-builder-ai.json": "ai.json" };

/**
 * Brings what older versions left into the folder, and never replaces what is already there.
 * `oldConfigs` are the places where config.yaml was. Returns the one that was copied.
 */
export function gatherSettings(oldConfigs: string[], home = homedir()): string | undefined {
  const folder = join(home, ".lore-builder"), config = join(folder, "config.yaml");
  try {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    for (const [old, name] of Object.entries(OLD)) {
      if (existsSync(join(home, old)) && !existsSync(join(folder, name))) renameSync(join(home, old), join(folder, name));
    }
    // The file made at the first start, if nobody changed it, holds nothing to keep.
    if (existsSync(config) && readFileSync(config, "utf8") !== TEMPLATE) return undefined;
    const found = oldConfigs.find((path) => existsSync(path) && readFileSync(path, "utf8") !== TEMPLATE);
    if (found) copyFileSync(found, config);
    return found;
  } catch { return undefined; } // a folder one cannot write to: the default settings are enough
}
