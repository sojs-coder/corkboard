import test from "node:test";
import assert from "node:assert/strict";
import { SOURCES } from "../src/lib/accounts/feeds/sources.ts";

const answer = (body) => async (url) => { assert.ok(new URL(url).protocol === "https:"); return Response.json(body); };

test("keys that aren't keys are never fetched", () => {
  const { prices, github, signalor } = SOURCES;
  assert.equal(prices.key(" $btc ", {}), "BTC-USD");
  assert.equal(prices.key("BRK.B", { market: "stock" }), "BRK.B");
  assert.equal(prices.key("buy milk", {}), null);
  assert.equal(prices.key("BTC/../x", {}), null);
  assert.equal(github.key("https://github.com/o/r/pull/7", {}), "o/r#7");
  assert.equal(github.key("#12 ingest lag", { repo: "o/r" }), "o/r#12");
  assert.equal(github.key("o/..", {}), null);
  assert.equal(signalor.key("TAVO", {}), null);
});

test("price and change", async () => {
  const got = await SOURCES.prices.column("BTC-USD", { fetch: answer({ last: "110", open: "100" }), secret: null, config: {} });
  assert.deepEqual(got, { price: "110.00", change: "+10.00%" });
});

test("issue rows skip pull requests and ask only for changes after the first run", async () => {
  const seen = [];
  const fetch = async (url) => { seen.push(new URL(url)); return Response.json([
    { number: 1, title: "a", html_url: "u", state: "open" }, { number: 2, title: "pr", html_url: "u", state: "open", pull_request: {} }]); };
  const ctx = { fetch, secret: "t", config: { repo: "o/r" } };
  assert.deepEqual((await SOURCES.github.rows(null, ctx)).map((i) => i.n), [1]);
  await SOURCES.github.rows("2026-01-01T00:00:00Z", ctx);
  assert.deepEqual(seen.map((u) => [u.searchParams.get("state"), u.searchParams.get("since")]), [["open", null], ["all", "2026-01-01T00:00:00Z"]]);
});
