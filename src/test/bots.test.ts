import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { backUp, listBackups, restoreBackup } from "../core/backup.js";
import { createBot, imagePath, listBots, removeBot, restoreBot, saveBot, setBotImage } from "../core/bots.js";
import { cardFromBot } from "../core/bot-cards.js";
import { lint } from "../core/lint.js";
import { ConflictError, removeCard } from "../core/edit.js";
import { build } from "../core/export.js";
import { PERSONA_OUTLINE } from "../core/bot-fields.js";
import { cleanPng, withCharacter } from "../core/png.js";
import { buildSillyTavern, exportBot } from "../core/sillytavern.js";
import { listTrash } from "../core/trash.js";
import { hash, Universe } from "../core/universe.js";

let dir: string, u: Universe;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "lore-bots-"));
  cpSync(fileURLToPath(new URL("../../demo", import.meta.url)), dir, { recursive: true });
  u = new Universe(dir);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const bot = (file: string) => listBots(u).bots.find((b) => b.file === file)!;

test("a bot keeps any text exactly, and the fields and comments added by hand", () => {
  const file = createBot(u, "Wren Ashby"), path = join(u.bots, file);
  writeFileSync(path, `# mine\n${readFileSync(path, "utf8")}custom: [1, 2]\n`);
  const texts = { description: "  Two spaces\n\n\ttab: \"quotes\" # not a comment\n- {{char}}\n\n", first_mes: "*waves*\n---\n<START> é 🙂", mes_example: "yes", alternate_greetings: ["", "one\ntwo "] };
  saveBot(u, file, bot(file).hash, texts);
  assert.deepEqual(bot(file).fields, { name: "Wren Ashby", custom: [1, 2], ...texts });
  assert.match(readFileSync(path, "utf8"), /^# mine\n/);
  const stale = bot(file).hash;
  saveBot(u, file, stale, { description: "", alternate_greetings: [] });
  assert.deepEqual(Object.keys(bot(file).fields), ["name", "custom", "first_mes", "mes_example"]);
  assert.throws(() => saveBot(u, file, stale, { scenario: "x" }), ConflictError);
  assert.throws(() => saveBot(u, "../world.yaml", "", {}), /invalid bot file/);
});

test("bots are not in the lorebook, and an unreadable one does not hide the others", () => {
  const before = build(u).json;
  createBot(u, "Wren Ashby");
  writeFileSync(join(u.bots, "broken.yaml"), "name: [");
  assert.equal(build(u).json, before);
  assert.deepEqual(listBots(u).bots.map((b) => b.name), ["Odile Marsh", "Wren Ashby"]);
  assert.deepEqual(listBots(u).invalid.map((i) => i.file), ["broken.yaml"]);
});

test("a bot made from a card starts with its text, lists included", () => {
  const file = createBot(u, "Ferry Guild", "factions/ferry-guild.md");
  assert.match(String(bot(file).fields.description), /Characters:\n- Ines Corran/);
  assert.equal(createBot(u, "Ferry Guild"), "ferry-guild-2.yaml");
});

test("a removed bot can be restored, and backups contain the bots", () => {
  const file = "odile-marsh.yaml", text = readFileSync(join(u.bots, file), "utf8");
  backUp(u);
  removeBot(u, file, bot(file).hash);
  const [item] = listTrash(u);
  assert.deepEqual([item!.kind, item!.name], ["bot", "Odile Marsh"]);
  assert.equal(restoreBot(u, item!.file), file);
  assert.equal(readFileSync(join(u.bots, file), "utf8"), text);
  assert.throws(() => restoreBot(u, "../bots/odile-marsh.yaml"), /no longer in the trash/);
  rmSync(join(u.bots, file));
  restoreBackup(u, listBackups(u).at(-1)!.name);
  assert.ok(existsSync(join(u.bots, file)));
});

test("the SillyTavern character has every field, and the lorebook only when asked", () => {
  const alone = JSON.parse(exportBot(u, "odile-marsh.yaml", false).json!), full = JSON.parse(exportBot(u, "odile-marsh.yaml", true).json!);
  assert.equal(alone.spec, "chara_card_v2");
  assert.equal(alone.data.first_mes, bot("odile-marsh.yaml").fields.first_mes);
  assert.equal(alone.data.character_book, undefined);
  assert.equal(full.data.character_book.name, "Saltmere");
  assert.deepEqual(full.data.character_book.entries.map((e: any) => [e.comment, e.keys, e.content]),
    JSON.parse(build(u).json!).map((e: any) => [e.name, e.key, e.content]));
});

const PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const hidden = (png: Buffer) => { const at = png.indexOf("tEXtchara\0"); return at < 0 ? undefined : Buffer.from(png.toString("latin1", at + 10, at + 4 + png.readUInt32BE(at - 4)), "base64").toString("utf8"); };

test("a bot with an image is exported as a PNG with the character inside, and only that one", () => {
  const file = "odile-marsh.yaml", other = withCharacter(Buffer.from(PIXEL, "base64"), "someone else");
  assert.equal(hidden(other), "someone else");
  assert.equal(exportBot(u, file, true).png, undefined);
  setBotImage(u, file, other.toString("base64"));
  assert.equal(readFileSync(imagePath(u, file)).toString("base64"), PIXEL);
  const { json, png } = exportBot(u, file, true);
  assert.equal(png!.fileName, "Odile Marsh.png");
  assert.equal(hidden(Buffer.from(png!.data, "base64")), json);
  assert.equal(cleanPng(Buffer.from(png!.data, "base64")).toString("base64"), PIXEL);
  assert.throws(() => setBotImage(u, file, Buffer.from("GIF89a").toString("base64")), /not a PNG/);
  assert.throws(() => setBotImage(u, file, other.subarray(0, 60).toString("base64")), /damaged/);
});

test("the image of a bot follows it to the trash can and back, and is in the backups", () => {
  const file = "odile-marsh.yaml", image = imagePath(u, file);
  setBotImage(u, file, PIXEL);
  const backup = backUp(u);
  assert.ok(existsSync(join(backup, "bots", "odile-marsh.png")));
  removeBot(u, file, bot(file).hash);
  assert.ok(!existsSync(image));
  assert.equal(listTrash(u).length, 1);
  restoreBot(u, listTrash(u)[0]!.file);
  assert.ok(bot(file).image);
  setBotImage(u, file, null);
  assert.equal(bot(file).image, undefined);
});

test("the pronouns of JanitorAI are reported, and the text is exported as it is", () => {
  const file = "odile-marsh.yaml", harbor = u.file("locations/harbor.md");
  assert.deepEqual(exportBot(u, file, true).pronouns, []); // it has {{char}} and {{user}}
  const { fields } = bot(file), scenario = "{{user}} drops {{poss}} bag. {{Sub}} waits, {{ poss }} hat on.";
  saveBot(u, file, bot(file).hash, { ...fields, scenario, creator_notes: "{{ref}}" });
  writeFileSync(harbor, readFileSync(harbor, "utf8").replace("Locals", "{{obj}} Locals"));
  const mine = { name: "Odile Marsh (bot)", macros: ["{{poss}}", "{{sub}}"] }, card = { name: "Harbor", macros: ["{{obj}}"] };
  const r = exportBot(u, file, true);
  assert.deepEqual(r.pronouns, [mine, card]);
  assert.equal(JSON.parse(r.json!).data.scenario, scenario);
  assert.deepEqual(exportBot(u, file, false).pronouns, [mine]);
  assert.deepEqual(buildSillyTavern(u).pronouns, [card]);
});

test("a bot can be exported without its own card, which stays in the world", () => {
  const file = "odile-marsh.yaml", own = "characters/odile-marsh.md";
  writeFileSync(join(u.world, "characters", "logbook.md"), "---\nname: Logbook\nkeys: [logbook]\n---\nHers.\n");
  mkdirSync(join(u.world, "characters", "odile-marsh"));
  writeFileSync(join(u.world, "characters", "odile-marsh", "pipe.md"), "---\nname: Pipe\nkeys: [pipe]\n---\nHers.\n");
  const book = (r: { json?: string }) => JSON.parse(r.json!).data.character_book, names = (b: any) => b.entries.map((e: any) => e.comment).sort();
  const full = exportBot(u, file, true), without = exportBot(u, file, true, false, own);
  assert.deepEqual(names(book(without)), names(book(full)).filter((n: string) => n !== "Odile Marsh"));
  assert.ok(names(book(without)).includes("Pipe"));
  assert.equal(without.count, full.count - 1);
  assert.deepEqual([book(full).name, book(without).name], ["Saltmere", "Saltmere for Odile Marsh"]);
  assert.ok(existsSync(u.file(own)));
  assert.ok(!existsSync(join(u.root, "dist", "sillytavern"))); // the copy of the whole world is not replaced
});

test("the character's note is exported where SillyTavern reads it", () => {
  const file = "odile-marsh.yaml", extensions = () => JSON.parse(exportBot(u, file, false).json!).data.extensions;
  assert.deepEqual(extensions(), {});
  saveBot(u, file, bot(file).hash, { ...bot(file).fields, character_note: "Slow pace. {{char}} waits for {{obj}}." });
  assert.deepEqual(extensions(), { depth_prompt: { prompt: "Slow pace. {{char}} waits for {{obj}}.", depth: 4, role: "system" } });
  assert.deepEqual(exportBot(u, file, false).pronouns, [{ name: "Odile Marsh (bot)", macros: ["{{obj}}"] }]);
  assert.match(readFileSync(join(u.bots, file), "utf8"), /^character_note: /m);
});

test("the recommended persona goes at the end of the creator's notes, without its empty lines", () => {
  const file = "odile-marsh.yaml", notes = () => JSON.parse(exportBot(u, file, false).json!).data.creator_notes;
  assert.equal(notes(), "");
  saveBot(u, file, bot(file).hash, { recommended_persona: PERSONA_OUTLINE });
  assert.equal(notes(), "");
  const persona = PERSONA_OUTLINE.replace("Name: ", "Name: Tess").replace("Background: ", "Background:\nA cartographer.");
  saveBot(u, file, bot(file).hash, { recommended_persona: persona });
  assert.equal(notes(), "## Recommended persona\n\nName: Tess\nBackground:\nA cartographer.");
  saveBot(u, file, bot(file).hash, { creator_notes: "Best at night." });
  assert.equal(notes(), "Best at night.\n\n## Recommended persona\n\nName: Tess\nBackground:\nA cartographer.");
  assert.deepEqual([bot(file).fields.creator_notes, bot(file).fields.recommended_persona], ["Best at night.", persona]);
});

test("a character made from a bot joins the world, and both remember each other", () => {
  const file = createBot(u, "Wren Ashby"), card = (path: string) => u.loadAll().find((c) => c.rel === path)!;
  saveBot(u, file, bot(file).hash, { description: "{{char}} is Wren Ashby, 30. {{char}} is a diver. {{ CHAR }} owes {{user}} $& money.", scenario: "At sea.", character_note: "Slow." });
  const path = cardFromBot(u, file);
  assert.equal(path, "characters/wren-ashby.md");
  assert.equal(card(path).text, "Wren Ashby, 30. Wren Ashby is a diver. Wren Ashby owes {{user}} $& money.");
  assert.deepEqual([card(path).tags, card(path).keys, card(path).meta.bots], [["character"], ["Wren Ashby"], [file]]);
  assert.ok(!build(u).json!.includes(file)); // the link stays here
  assert.deepEqual(lint(u.loadAll(), u.config()).filter((p) => p.path === path), []);
  assert.equal(cardFromBot(u, file), "characters/wren-ashby-2.md"); // nothing is replaced

  const card2 = "characters/wren-ashby-2.md";
  removeCard(u, card2, hash(u.read(card2)));
  assert.equal(cardFromBot(u, "odile-marsh.yaml", listTrash(u)[0]!.file), card2);
  assert.deepEqual(card(card2).meta.bots, [file, "odile-marsh.yaml"]);
  const other = createBot(u, "Another Wren", path);
  assert.deepEqual(card(path).meta.bots, [file, other]);
  assert.throws(() => cardFromBot(u, "gone.yaml"), /no longer there/);
});
