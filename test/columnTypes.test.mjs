import test from "node:test";
import assert from "node:assert/strict";
import { COLUMN_KINDS as K, KIND_IDS, parseItems, resolveType } from "../src/lib/columnTypes.ts";

test("each type stores one canonical form and refuses the rest", () => {
  assert.equal(K.number.clean(" +1,234.50% ", []), "1234.50");
  assert.equal(K.number.clean("ten", []), null);
  assert.equal(K.currency.show("64123.00"), "$64,123.00");
  assert.equal(K.date.clean("2026-02-30", []), null);
  assert.equal(K.date.clean("2026-12-29", []), "2026-12-29");
  assert.equal(K.select.clean("x", ["a"]), null);
  assert.equal(K.multi.clean("a, b, a", []), '["a","b"]');
  assert.equal(K.list.clean("one\ntwo, three\none", []), '["one","two, three","one"]');
  assert.equal(K.checkbox.clean("false", []), "");
  assert.equal(K.url.clean("example.com/x", []), "https://example.com/x");
  assert.equal(K.url.clean("javascript:alert(1)", []), null);
  assert.deepEqual(parseItems("[draft"), ["[draft"]);
  for (const id of KIND_IDS) assert.equal(K[id].clean("", []), "", id);
});

test("a chosen type wins over the imported and built-in ones", () => {
  assert.equal(resolveType({ table: "tasks", column: "due" }).type, "date");
  assert.deepEqual(resolveType({ table: "tasks", column: "legacy_x", legacy: "select", choices: ["a"] }), { type: "select", options: ["a"] });
  assert.equal(resolveType({ table: "tasks", column: "due", type: "text" }).type, "text");
});
