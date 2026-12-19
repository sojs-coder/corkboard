// Sheet sorting and search: node --test test/rowsort.test.mjs
import { strict as assert } from "node:assert";
import { test } from "node:test";
import { fieldKey, matches, sortRows } from "../src/lib/rowsort.ts";

test("sorts with empties last both ways, numbers numerically", () => {
  const col = { id: "n", name: "N", type: "number", options: [] };
  const rows = [{ v: "10" }, { v: null }, { v: "9" }, { v: "$2" }];
  const key = (r) => fieldKey(col, r.v);
  assert.deepEqual(sortRows(rows, key, 1).map((r) => r.v), ["$2", "9", "10", null]);
  assert.deepEqual(sortRows(rows, key, -1).map((r) => r.v), ["10", "9", "$2", null]);
});

test("select sorts by option order; search needs every word", () => {
  const col = { id: "s", name: "S", type: "select", options: ["high", "low"] };
  assert.ok(fieldKey(col, "high") < fieldKey(col, "low"));
  assert.ok(matches("acme ali", "Alice at ACME"));
  assert.ok(!matches("acme bob", "Alice at ACME"));
});
