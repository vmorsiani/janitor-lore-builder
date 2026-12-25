import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DEFAULTS, deviceFilter, loadConfig, parseConfig } from "../core/config.js";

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
