import assert from "node:assert/strict";
import { test } from "node:test";
import { mentionFinder, replaceName } from "../core/mentions.js";

const card = (path: string, name: string, ...keys: string[]) => ({ path, name, keys });

test("a text names cards, with their name or a key used as a name", () => {
  const find = mentionFinder([card("odile", "Odile Marsh", "Odile", "keeper"), card("harbor", "Harbor"), card("master", "Harbor Master"),
    card("old", "old mill"), card("bram", "Bram Tillery", "ferryman", "Island"), card("cafe", "C+ (café)", "/x/"), card("kana", "灯台")], ["island"]);
  const cases: [string, string[]][] = [
    ["odile marsh waits. Then Odile's lamp.", ["odile"]], ["She saw Odile.", ["odile"]], ["Odiles, Bodile", []],
    ["The Harbor Master is late.", ["master"]], ["The harbor is quiet. The Harbor too.", ["harbor"]], ["the harbor", []],
    ["By the Old Mill.", ["old"]], ["Ask the ferryman. Ferryman or not.", []], ["They call him Ferryman.", ["bram"]],
    ["The Island sleeps.", []], ["At C+ (café)!", ["cafe"]], ["灯台", ["kana"]], ["Bram Tillery and Odile Marsh", ["bram", "odile"]], ["", []],
  ];
  for (const [text, paths] of cases) assert.deepEqual(find(text), paths, text);
  assert.deepEqual(mentionFinder([], [])("Odile"), []);
});

test("a name is replaced where it is written whole, and not inside another name", () => {
  const { text, places } = replaceName("Harbor, the Harbor Master, harbor, Harbors. At the Harbor's edge.", "Harbor", "Old $& Harbor", ["Harbor Master"]);
  assert.equal(text, "Old $& Harbor, the Harbor Master, harbor, Harbors. At the Old $& Harbor's edge.");
  assert.deepEqual([places.length, places[1]!.after], [2, "'s edge."]);
  // A new name that contains the former one is not doubled.
  assert.equal(replaceName("Odile, or Odile Marsh", "Odile", "Odile Marsh", []).text, "Odile Marsh, or Odile Marsh");
  assert.equal(replaceName("Odile", "Odile", "Odile", []).places.length, 0);
});
