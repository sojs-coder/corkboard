// Email quote clipping: node --test test/quote.test.mjs
import { strict as assert } from "node:assert";
import { test } from "node:test";
import { hasQuote, splitQuote } from "../src/lib/components/email/types.ts";

test("plain text splits at the quoted history", () => {
  assert.deepEqual(splitQuote("Remove me\n\nDeb\n\nOn Dec 18, 2026, at 8:49 AM, M F <m@x.com> wrote:\n> hi"),
    ["Remove me\n\nDeb", "On Dec 18, 2026, at 8:49 AM, M F <m@x.com> wrote:\n> hi"]);
  assert.equal(splitQuote("On Thu, Dec 17, 2026 04:27 PM, Gavin Whitney <\ng@u.edu> wrote:\nx")[1], "");
  assert.equal(splitQuote("Hi\n-----Original Message-----\nFrom: a")[0], "Hi");
  assert.deepEqual(splitQuote("no quote here"), ["no quote here", ""]);
});

test("html quote markers", () => {
  assert.ok(hasQuote('<div class="gmail_quote gmail_quote_container">'));
  assert.ok(hasQuote("<blockquote type=\"cite\">"));
  assert.ok(!hasQuote("<blockquote>plain</blockquote>"));
});
