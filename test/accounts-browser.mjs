// Real-browser check of download caching across the accounts cutover, on one
// origin, with synthetic data only. Optional: needs Playwright with Chromium
// (not a dependency of this repo), a build, and a disposable PostgreSQL.
//
//   npm run build
//   TEST_PG_ADMIN_URL=postgres://postgres@127.0.0.1:5432/postgres node test/accounts-browser.mjs
//
// It shows the risk the cutover docs describe (a pre-cutover download is
// still answered from the browser cache after the cutover, which now runs at
// start-up), then checks that signing in clears it, that board downloads are
// never cached, and that a second account, signed up on the same browser,
// can't open the first account's files.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import pg from "pg";

const require = createRequire(import.meta.url);
let chromium;
try {
  ({ chromium } = require("playwright"));
} catch {
  console.log("SKIPPED: Playwright is not installed (try NODE_PATH=$(npm root -g)).");
  process.exit(0);
}
const ADMIN = process.env.TEST_PG_ADMIN_URL;
if (!ADMIN) {
  console.log("Set TEST_PG_ADMIN_URL to a disposable PostgreSQL server.");
  process.exit(1);
}

const rand = (n = 18) => randomBytes(n).toString("base64url");
const PASSWORD = `pw-${rand()}`;
const API_KEY = rand(24);
const OWNER = `owner.${randomBytes(3).toString("hex")}@example.test`;
const BOB = `bob.${randomBytes(3).toString("hex")}@example.test`;
const BOB_PW = `bob-${rand()}`;
const DB = `cb_browser_${randomBytes(5).toString("hex")}`;
const dbUrl = Object.assign(new URL(ADMIN), { pathname: `/${DB}` }).toString();
const PHOTO = randomBytes(40_000);

const port = await new Promise((resolve) => {
  const s = createServer();
  s.listen(0, "127.0.0.1", () => {
    const { port } = s.address();
    s.close(() => resolve(port));
  });
});
const base = `http://127.0.0.1:${port}`;

async function start(env) {
  const child = spawn(process.execPath, ["server.js"], {
    env: { PATH: process.env.PATH, HOME: process.env.HOME, PORT: String(port), HOST: "127.0.0.1", COOKIE_SECURE: "false", DATABASE_URL: dbUrl, ...env },
    stdio: "ignore",
    detached: true,
  });
  for (let i = 0; i < 400; i++) {
    try {
      if ((await fetch(`${base}/api/health`)).ok) return child;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error("server did not start");
}
async function stop(child) {
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    child.kill(); // no process groups on Windows
  }
  for (let i = 0; i < 80; i++) {
    try {
      await fetch(`${base}/api/health`);
    } catch {
      return;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
}

const admin = new pg.Client({ connectionString: ADMIN });
await admin.connect();
await admin.query(`create database ${DB}`);
const browser = await chromium.launch();
let server;
try {
  // 1. Shared board (accounts forced off) with a photo; the browser views it.
  server = await start({ ACCOUNTS_MODE: "off", AUTH_PASSWORD: PASSWORD, API_KEY });
  const fd = new FormData();
  fd.append("file", new Blob([PHOTO], { type: "image/png" }), "synthetic.png");
  const fileId = (await (await fetch(`${base}/api/files`, { method: "POST", headers: { Authorization: `Bearer ${API_KEY}` }, body: fd })).json()).id;
  await fetch(`${base}/api/items`, {
    method: "POST",
    headers: { Authorization: `Bearer ${API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ id: "syn-photo1", kind: "photo", x: 0, y: 0, w: 200, h: 200, text: "Synthetic photo", fileId, fileName: "synthetic.png", mime: "image/png" }),
  });
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto(`${base}/login`);
  await page.fill("input[type=password]", PASSWORD);
  await page.click("button[type=submit]");
  await page.waitForURL(`${base}/`);
  const get = (path) =>
    page.evaluate(async (p) => {
      const r = await fetch(p);
      const b = new Uint8Array(await r.arrayBuffer());
      let h = 0;
      for (const x of b) h = (h * 31 + x) >>> 0;
      return { status: r.status, len: b.length, h, cc: r.headers.get("cache-control") };
    }, path);
  const v1 = await get(`/api/files/${fileId}`);
  assert.equal(v1.status, 200);
  assert.equal(v1.cc, "private, max-age=31536000, immutable");
  await stop(server);

  // 2. Restart on the same origin with OWNER_EMAIL set: accounts turn on and
  // the old board moves to the owner at start-up.
  server = await start({ AUTH_PASSWORD: PASSWORD, OWNER_EMAIL: OWNER });
  const status = spawnSync(process.execPath, ["scripts/accounts.mjs", "status"], {
    env: { PATH: process.env.PATH, DATABASE_URL: dbUrl, OWNER_EMAIL: OWNER },
    encoding: "utf8",
  });
  assert.match(status.stdout, /complete \(legacy tables frozen\)/, status.stdout);
  assert.equal((await fetch(`${base}/api/files/${fileId}`)).status, 404, "server refuses the old path");

  // 3. The documented risk: before anyone signs in, the old URL is still answered from cache.
  const stale = await get(`/api/files/${fileId}`);
  console.log(`before sign-in, old URL in this browser: ${stale.status} (${stale.len} bytes; 200 means served from the pre-cutover cache)`);

  // 4. Signing in sends Clear-Site-Data: "cache"; the old URL then reaches the server and is refused.
  await page.goto(`${base}/login`);
  await page.fill("input[type=email]", OWNER);
  await page.fill("input[type=password]", PASSWORD);
  await page.click("button[type=submit]");
  await page.waitForURL(`${base}/`);
  const after = await get(`/api/files/${fileId}`);
  assert.equal(after.status, 404, "cache cleared at sign-in; old path refused");
  // The old board is the owner's default board.
  const ownerBoard = await page.evaluate(async () => (await (await fetch("/api/boards")).json())[0].id);
  await page.goto(`${base}/b/${ownerBoard}`);
  const img = await page.getAttribute("img", "src");
  assert.equal(img, `/api/v2/boards/${ownerBoard}/files/${fileId}`);
  const own = await get(img);
  assert.equal(own.status, 200);
  assert.equal(own.cc, "no-store");
  assert.equal(own.len, PHOTO.length);

  // 5. Sign out, then sign up a second account (sign-up is open) on the same browser.
  await page.evaluate(() => fetch("/api/logout", { method: "POST" }));
  const out = await get(img);
  assert.equal(out.status, 401, "signed out: board download not served from cache");
  await page.goto(`${base}/signup`);
  await page.fill("input[type=email]", BOB);
  await page.fill("input[type=password]", BOB_PW);
  await page.click("button[type=submit]");
  await page.waitForURL(`${base}/`);
  for (const path of [img, `/api/v2/files/${fileId}`, `/api/files/${fileId}`]) {
    const r = await get(path);
    assert.equal(r.status, 404, `second account on the same browser: ${path}`);
  }
  // Same id on the second account's board (written directly, as ids are
  // server-made): it gets its own bytes only, uncached.
  const bobBoard = await page.evaluate(async () => (await (await fetch("/api/boards")).json())[0].id);
  const bobBytes = randomBytes(700);
  const c = new pg.Client({ connectionString: dbUrl });
  await c.connect();
  await c.query("insert into cb_files (board_id, id, name, mime, size, data) values ($1, $2, 'same.png', 'image/png', $3, $4)", [bobBoard, fileId, bobBytes.length, bobBytes]);
  await c.end();
  const mine = await get(`/api/v2/boards/${bobBoard}/files/${fileId}`);
  assert.equal(mine.status, 200);
  assert.equal(mine.len, bobBytes.length, "second account sees its own file under the same id");
  assert.equal(mine.cc, "no-store");
  assert.equal((await get(img)).status, 404, "and still not the owner's");
  console.log("browser check passed");
} finally {
  await browser.close();
  if (server) await stop(server);
  await admin.query(`drop database if exists ${DB} with (force)`);
  await admin.end();
}
