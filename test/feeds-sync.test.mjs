// Feed rows against a real PostgreSQL and the built app, with GitHub faked.
//   npm run build
//   TEST_PG_ADMIN_URL=postgres://postgres@127.0.0.1:5432/postgres node --test test/feeds-sync.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer } from "node:net";
import pg from "pg";

const ADMIN = process.env.TEST_PG_ADMIN_URL;
const FAKE = `
const real = globalThis.fetch;
const issue = { number: 7, title: "Seven", state: "open", html_url: "https://github.com/o/r/issues/7" };
globalThis.fetch = async (input, init) => {
  const u = new URL(typeof input === "string" ? input : input.url ?? input);
  if (u.hostname === "api.exchange.coinbase.com") return u.pathname.includes("BTC-USD") ? Response.json({ last: "110", open: "100" }) : new Response("", { status: 404 });
  if (u.hostname !== "api.github.com") return real(input, init);
  if (u.pathname === "/user") return Response.json({ login: "fixture" });
  if (u.pathname === "/search/issues") return Response.json({ items: [issue] });
  if (u.pathname.endsWith("/issues")) return Response.json([issue]);
  return Response.json(issue);
};`;

test("feed rows: no duplicates, and deleted tasks stay deleted", { skip: !ADMIN && "set TEST_PG_ADMIN_URL" }, async (t) => {
  const name = `cork_feeds_${randomBytes(4).toString("hex")}`;
  const admin = new pg.Client({ connectionString: ADMIN });
  await admin.connect();
  await admin.query(`create database ${name}`);
  const url = new URL(ADMIN); url.pathname = `/${name}`;
  const fake = path.join(mkdtempSync(path.join(tmpdir(), "feeds-")), "fake.mjs");
  writeFileSync(fake, FAKE);
  const port = await new Promise((done) => { const s = createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => done(port)); }); });
  const base = `http://127.0.0.1:${port}`;
  let server;
  const start = async (extra) => {
    server = spawn(process.execPath, ["--import", fake, "server.js"], { stdio: "ignore", env: { PATH: process.env.PATH, PORT: String(port), HOST: "127.0.0.1", ORIGIN: base,
      COOKIE_SECURE: "false", DATABASE_URL: url.href, AUTH_PASSWORD: randomBytes(16).toString("hex"), AUTH_SECRET: randomBytes(32).toString("hex"),
      SECRETS_KEY: randomBytes(32).toString("hex"), GOOGLE_SYNC: "off", ...extra } });
    for (let i = 0; i < 100; i++) { if (await fetch(`${base}/api/health`).then((r) => r.ok, () => false)) return; await new Promise((r) => setTimeout(r, 100)); }
    throw new Error("server did not start");
  };
  const stop = () => new Promise((done) => { server.once("exit", done); server.kill(); });
  const db = new pg.Client({ connectionString: url.href });
  t.after(async () => { server?.kill(); await db.end().catch(() => {}); await admin.query(`drop database ${name} with (force)`); await admin.end(); });

  let cookie;
  const send = async (method, p, body) => {
    const r = await fetch(base + p, { method, headers: { Origin: base, "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) }, body: body && JSON.stringify(body) });
    const set = r.headers.getSetCookie().find((c) => c.startsWith("cb_acct="));
    if (set) cookie = set.split(";")[0];
    return { status: r.status, data: await r.json().catch(() => null) };
  };
  const env = { CORKBOARD_TABLES_DRAFT: "on", CORKBOARD_TABLES_WRITE: "on" };
  await start(env);
  assert.equal((await send("POST", "/api/signup", { email: "feeds@example.test", password: "fixture-only-password-1" })).status, 201);
  await send("POST", "/api/tasks", { title: "first" });
  const sql = spawnSync(process.execPath, ["scripts/table-first/cutover.mjs"], { encoding: "utf8" }).stdout;
  const cut = spawnSync("psql", ["-XAtq", "-v", "ON_ERROR_STOP=1", url.href], { input: sql, encoding: "utf8" });
  assert.equal(cut.status, 0, cut.stderr);
  await db.connect();
  assert.equal((await send("PUT", "/api/account/github", { token: "ghp_fixturefixturefixture" })).status, 200);
  const table = (await db.query("select id from cork_tables.tables where slug = 'tasks'")).rows[0].id;
  const add = () => send("POST", "/api/tables-draft/feeds", { add: { kind: "rows", source: "github", table, repo: "o/r" } });
  const count = async () => (await db.query("select count(*)::int as n from cb_tasks where github->>'issue' = '7'")).rows[0].n;

  // Two adds at once make one feed and one task.
  assert.deepEqual((await Promise.all([add(), add()])).map((r) => r.status).sort(), [200, 409]);
  assert.equal(await count(), 1);
  assert.equal((await db.query("select count(*)::int as n from cb_feeds")).rows[0].n, 1);

  // Deleted, then a board that syncs the same repo runs: it stays deleted.
  await db.query("delete from cb_tasks where github->>'issue' = '7'");
  const board = (await send("GET", "/api/boards")).data[0].id;
  await db.query("update cb_boards set github = '{o/r}' where id = $1", [board]);
  const synced = await send("POST", `/api/boards/${board}/github`, {});
  assert.equal(synced.status, 200);
  assert.equal(synced.data.added, 1, "the board still pins the issue");
  assert.equal(await count(), 0);

  // Removing and adding the feed again doesn't bring it back either.
  const feed = (await db.query("select id from cb_feeds")).rows[0].id;
  assert.equal((await send("POST", "/api/tables-draft/feeds", { remove: feed })).status, 200);
  assert.equal((await add()).status, 200);
  assert.equal(await count(), 0);

  // A column feed: when a row's key changes and the new lookup fails, the old key's value goes.
  const post = (body) => send("POST", "/api/tables-draft", body);
  const watch = (await post({ op: "table", label: "Watchlist" })).data.id;
  const row = (await post({ op: "add", table: watch, name: "BTC" })).data.id;
  assert.equal((await send("POST", "/api/tables-draft/feeds", { add: { kind: "column", source: "prices", table: watch, label: "Price", field: "price", key: "name" } })).status, 200);
  const shown = async () => Object.values((await post({ query: { table: watch } })).data.rows[0].cells);
  assert.deepEqual(await shown(), ["110.00"]);
  await post({ op: "rename", row, name: "ETH" });
  const column = (await db.query("select id from cb_feeds where kind = 'column'")).rows[0].id;
  await send("POST", "/api/tables-draft/feeds", { refresh: column });
  assert.deepEqual(await shown(), []);
  await stop();
});
