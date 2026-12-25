/**
 * Builds the ready-to-run zips in release/, one per system. Each contains the compiled tool, its
 * dependencies and Node.js, so that users have nothing to install. Needs tar and zip (Linux or macOS).
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const NODE = "v26.15.1";
const TARGETS = {
  "windows": { node: "win-x64", launcher: "start.bat" },
  "mac-apple-silicon": { node: "darwin-arm64", launcher: "start.command" },
  "mac-intel": { node: "darwin-x64", launcher: "start.command" },
  "linux": { node: "linux-x64", launcher: "start.sh" },
};

const root = fileURLToPath(new URL("..", import.meta.url));
const out = join(root, "release"), work = join(out, "work");
const { version, dependencies } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const launchers = join(root, "scripts", "launchers");

async function download(file) {
  const res = await fetch(`https://nodejs.org/dist/${NODE}/${file}`);
  if (!res.ok) throw new Error(`${res.status} on ${res.url}`);
  return Buffer.from(await res.arrayBuffer());
}

const checksums = new Map((await download("SHASUMS256.txt")).toString().trim().split("\n")
  .map((line) => line.split(/\s+/)).map(([sum, file]) => [file, sum]));

async function downloadChecked(file) {
  const data = await download(file);
  const sum = createHash("sha256").update(data).digest("hex");
  if (sum !== checksums.get(file)) throw new Error(`Wrong checksum for ${file}`);
  return data;
}

/** Puts the Node.js program and its license in `runtime`. */
async function addNode(target, runtime) {
  const windows = target.startsWith("win");
  // The Windows archive is a zip, which tar cannot read everywhere: take the bare exe and the common license.
  const name = `node-${NODE}-${windows ? "linux-x64" : target}`;
  const archive = join(work, `${name}.tar.gz`);
  writeFileSync(archive, await downloadChecked(`${name}.tar.gz`));
  execFileSync("tar", ["-xzf", archive, "-C", work, `${name}/bin/node`, `${name}/LICENSE`]);
  mkdirSync(runtime, { recursive: true });
  copyFileSync(join(work, name, "LICENSE"), join(runtime, "LICENSE"));
  if (windows) writeFileSync(join(runtime, "node.exe"), await downloadChecked(`${target}/node.exe`));
  else {
    copyFileSync(join(work, name, "bin", "node"), join(runtime, "node"));
    chmodSync(join(runtime, "node"), 0o755);
  }
}

const crlf = (text) => text.replaceAll("\n", "\r\n");

rmSync(out, { recursive: true, force: true });
for (const [system, { node, launcher }] of Object.entries(TARGETS)) {
  const folder = join(work, system, "lore-builder"), app = join(folder, "app");
  mkdirSync(app, { recursive: true });
  cpSync(join(root, "lib"), join(app, "lib"), { recursive: true, filter: (p) => p !== join(root, "lib", "test") });
  cpSync(join(root, "web"), join(app, "web"), { recursive: true });
  cpSync(join(root, "demo", "world"), join(app, "demo", "world"), { recursive: true });
  cpSync(join(root, "demo", "bots"), join(app, "demo", "bots"), { recursive: true });
copyFileSync(join(root, "demo", "world.yaml"), join(app, "demo", "world.yaml"));
  for (const f of ["package.json", "LICENSE"]) copyFileSync(join(root, f), join(app, f));
  for (const d of Object.keys(dependencies)) cpSync(join(root, "node_modules", d), join(app, "node_modules", d), { recursive: true });
  await addNode(node, join(app, "runtime"));

  const windows = launcher.endsWith(".bat");
  const script = readFileSync(join(launchers, windows ? "start.bat" : "start.sh"), "utf8");
  writeFileSync(join(folder, launcher), windows ? crlf(script) : script, { mode: 0o755 });
  const help = readFileSync(join(launchers, "START-HERE.txt"), "utf8");
  writeFileSync(join(folder, "START-HERE.txt"), windows ? crlf(help) : help);

  const zip = `lore-builder-${version}-${system}.zip`;
  execFileSync("zip", ["-qr", join(out, zip), "lore-builder"], { cwd: join(work, system) });
  console.log(`release/${zip}`);
}
rmSync(work, { recursive: true });
