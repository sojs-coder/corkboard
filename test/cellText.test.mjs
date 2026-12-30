import test from "node:test";
import assert from "node:assert/strict";
import { parseStructured, structuredText, recordText } from "../src/lib/accounts/cellText.ts";

const id = "d3c0a21e-2eb0-4c1a-9f3e-000000000001";

test("stored lists read as words", () => {
  assert.equal(structuredText(parseStructured("[]"), new Map()), "");
  assert.equal(structuredText(parseStructured(`["Ana","Bo"]`), new Map()), "Ana, Bo");
  assert.equal(structuredText(parseStructured(`["${id}"]`), new Map([[id, "Fix ingest"]])), "Fix ingest");
  assert.equal(structuredText(parseStructured(`["${id}"]`), new Map()), "1 link");
  assert.equal(parseStructured("[draft] notes"), null);
});

test("a record reads as field lines", () => {
  assert.equal(recordText({ title: "A", people: [], due: null, github: { issue: 7 } }), "title: A\ngithub:\n  issue: 7");
});
