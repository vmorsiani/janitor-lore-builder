import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { gatherSettings } from "../core/settings-folder.js";
import { DEFAULTS, deviceFilter, loadConfig, parseConfig, saveConfig } from "../core/config.js";

test("the file is created with the default settings, then read", () => {
  const dir = mkdtempSync(join(tmpdir(), "lore-config-")), path = join(dir, "config.yaml");
  assert.deepEqual(loadConfig(path).config, DEFAULTS);
  assert.ok(existsSync(path));
  assert.deepEqual(loadConfig(path), { config: DEFAULTS, warnings: [] });
  writeFileSync(path, "listen: maybe");
  assert.throws(() => loadConfig(path), /config\.yaml: listen must be true or false/);
  rmSync(dir, { recursive: true });
});

test("a wrong setting is refused, and an unknown one is reported", () => {
  for (const [text, message] of [
    ["whitelist: [192.168.1.300]", /192\.168\.1\.300/], ["whitelist: [192.168.1.0/33]", /range/], ["whitelist: ['192.168.1.*']", /range/],
    ["whitelist: 192.168.1.20", /must be a list/], ["port: 0", /port/], ["address: my-pc", /address/], ["hosts: ['https://a.example']", /name only/], ["- a", /no settings/],
  ] as const) assert.throws(() => parseConfig(text), message);
  assert.deepEqual(parseConfig("whitelst: [192.168.1.20]").warnings, ['unknown setting "whitelst"']);
});

test("only this computer and the listed devices are allowed", () => {
  const { config } = parseConfig("listen: true\nwhitelist:\n  - 192.168.1.20\n  - 10.0.0.0/24\n  - fd00::/8");
  const allowed = deviceFilter(config), local = "192.168.1.10";
  for (const ip of ["127.0.0.1", "::1", "::ffff:127.0.0.1", local, "192.168.1.20", "::ffff:192.168.1.20", "10.0.0.255", "fd12::1"]) assert.ok(allowed(ip, local), ip);
  for (const ip of [undefined, "", "192.168.1.21", "::ffff:192.168.1.21", "10.0.1.0", "fe80::1", "2001:db8::1"]) assert.ok(!allowed(ip, local), ip);
  assert.ok(!deviceFilter({ ...config, listen: false })("192.168.1.20", local));
});

test("a change from the page keeps the rest of the file", () => {
  const dir = mkdtempSync(join(tmpdir(), "lore-config-")), path = join(dir, "config.yaml"), read = () => readFileSync(path, "utf8");
  loadConfig(path);
  const template = read();
  assert.deepEqual(saveConfig(path, { ...DEFAULTS }), DEFAULTS);
  assert.equal(read(), template);
  assert.deepEqual(saveConfig(path, { listen: true, whitelist: ["192.168.1.20", "fd00::/8"] }).whitelist, ["192.168.1.20", "fd00::/8"]);
  assert.equal(read(), template.replace("listen: false", "listen: true").replace("whitelist:\n", 'whitelist:\n  - 192.168.1.20\n  - "fd00::/8"\n'));

  writeFileSync(path, "# mine\nmine: 1\nwhitelist:\n    - 192.168.1.20 # phone\n    - 192.168.1.21 # tablet\nhosts: [a.example]");
  saveConfig(path, { whitelist: ["192.168.1.20", "192.168.1.30"], hosts: ["a.example", "b.example"], port: 4600 });
  assert.equal(read(), "# mine\nmine: 1\nwhitelist:\n    - 192.168.1.20 # phone\n    - 192.168.1.30\nhosts: [a.example, b.example]\n\nport: 4600\n");
  saveConfig(path, { whitelist: [] });
  assert.deepEqual(loadConfig(path).config.whitelist, []);

  const before = read();
  assert.throws(() => saveConfig(path, { whitelist: ["my phone"] }), /my phone/);
  assert.throws(() => saveConfig(path, { listen: true, address: "203.0.113.7" }), /not an address of this computer/);
  assert.equal(read(), before);
  rmSync(dir, { recursive: true });
});

test("the settings of older versions go to one folder, once", () => {
  const home = mkdtempSync(join(tmpdir(), "lore-home-")), folder = join(home, ".lore-builder"), config = join(folder, "config.yaml");
  const old = join(home, "config.yaml"), text = (path: string) => readFileSync(path, "utf8");
  assert.equal(gatherSettings([old], home), undefined);
  loadConfig(config); // the first start writes the default settings
  writeFileSync(join(home, ".lore-builder.json"), "recent");
  writeFileSync(join(home, ".lore-builder-ai.json"), "key", { mode: 0o600 });
  writeFileSync(old, "port: 4600\n");
  assert.equal(gatherSettings([join(home, "missing.yaml"), old], home), old);
  assert.deepEqual([text(join(folder, "recent.json")), text(join(folder, "ai.json")), text(config)], ["recent", "key", "port: 4600\n"]);
  assert.deepEqual([existsSync(join(home, ".lore-builder-ai.json")), existsSync(old)], [false, true]);
  if (process.platform !== "win32") assert.equal(statSync(join(folder, "ai.json")).mode & 0o777, 0o600);

  writeFileSync(config, "port: 4700\n");
  writeFileSync(join(home, ".lore-builder-ai.json"), "another key");
  assert.equal(gatherSettings([old], home), undefined);
  assert.deepEqual([text(config), text(join(folder, "ai.json"))], ["port: 4700\n", "key"]);
  rmSync(home, { recursive: true });
});
