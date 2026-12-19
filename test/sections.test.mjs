// Card sections: node --test test/sections.test.mjs
import { strict as assert } from "node:assert";
import { test } from "node:test";
import { sectionsOf } from "../src/lib/sheets.ts";

test("cards govern sections", () => {

  const its = [
    { id: "c1", kind: "card", text: "Raise\nSeed round", y: 0 }, { id: "n1", kind: "note", text: "a" }, { id: "n2", kind: "note", text: "b" },
    { id: "c2", kind: "card", text: "Angle", y: 10 }, { id: "n3", kind: "note", text: "c" }, { id: "c3", kind: "card", text: "Alone", y: 20 },
  ];
  // c1 - n1 - n2 - c2 - n3: each note goes to its nearest card; c3 has nothing tied.
  const s = sectionsOf(its, [{ from: "c1", to: "n1" }, { from: "n1", to: "n2" }, { from: "n2", to: "c2" }, { from: "c2", to: "n3" }]);
  assert.deepEqual(s.map((x) => [x.card, x.name, x.description, [...x.ids].sort()]), [
    ["c1", "Raise", "Seed round", ["c1", "n1"]],
    ["c2", "Angle", "", ["c2", "n2", "n3"]],
  ]);
  // A note equally close to two cards is in both.
  const both = sectionsOf(its, [{ from: "c1", to: "n1" }, { from: "n1", to: "c2" }]);
  assert.deepEqual(both.map((x) => [...x.ids].sort()), [["c1", "n1"], ["c2", "n1"]]);

});
