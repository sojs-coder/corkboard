// Emailed sign-in codes against a disposable PostgreSQL and a real server.
// Outbound mail is captured by a preload that stands in for Google and Resend.
//
//   npm run build
//   TEST_PG_ADMIN_URL=postgres://postgres@127.0.0.1:5432/postgres node --test test/login-code.test.mjs
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import pg from "pg";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const ADMIN = process.env.TEST_PG_ADMIN_URL;
const dir = mkdtempSync(join(tmpdir(), "corkboard-code-test-"));
const OUTBOX = join(dir, "outbox.jsonl");
const DB = `cb_code_${randomBytes(6).toString("hex")}`;
const SECRETS_KEY = randomBytes(32).toString("base64url");
const EMAIL = "ada@example.test";
const OTHER = "bob@example.test";
const PASSWORD = `pw-${randomBytes(12).toString("base64url")}`;
const url = () => Object.assign(new URL(ADMIN), { pathname: `/${DB}` }).toString();
const servers = [];

writeFileSync(join(dir, "mail.mjs"), `
import { appendFileSync } from "node:fs";
const real = globalThis.fetch;
const mail = (id, subject, text, from = "ada@example.test") => ({
  id, threadId: id, snippet: text, internalDate: "1",
  payload: { mimeType: "text/plain", headers: [{ name: "Subject", value: subject }, { name: "From", value: from }], body: { data: Buffer.from(text).toString("base64url") } },
});
const inbox = {
  code: [mail("code", "Your Corkboard sign-in code", "code is 11112222"), mail("re", "Re: Your Corkboard sign-in code", "quoted 11112222")],
  lunch: [mail("lunch", "Lunch", "noon?")],
  // A code as the latest message, and as an earlier one, under another first subject.
  mixed: [mail("m1", "Plans", "hello"), mail("m2", "Your Corkboard sign-in code", "code is 33334444")],
  early: [mail("e1", "Plans", "hello"), mail("e2", "Fwd: YOUR CORKBOARD SIGN-IN CODE", "code is 55556666"), mail("e3", "Plans", "see 55556666")],
  resend: [mail("r1", "Your Corkboard sign-in code", "code is 99990000", "Corkboard <login@example.test>")],
  blind: [{ id: "b1", threadId: "blind", snippet: "code is 77778888", internalDate: "1" }],
};
globalThis.fetch = async (input, init) => {
  const u = String(input);
  if (u.startsWith("https://oauth2.googleapis.com/token")) return Response.json({ access_token: "t", expires_in: 3600 });
  const read = u.match(/\\/users\\/me\\/threads(?:\\/(\\w+))?\\?/);
  if (read) return Response.json(read[1] ? { id: read[1], messages: inbox[read[1]] } : { threads: Object.keys(inbox).map((id) => ({ id })) });
  if (u.startsWith("https://gmail.googleapis.com/") || u.startsWith("https://api.resend.com/")) {
    appendFileSync(${JSON.stringify(OUTBOX)}, JSON.stringify({ url: u, body: Buffer.from(init.body).toString() }) + "\\n");
    return Response.json({ id: "m", threadId: "t" });
  }
  return real(input, init);
};
`);

const freePort = () =>
  new Promise((resolve) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

async function start(env = {}) {
  const port = await freePort();
  const child = spawn(process.execPath, ["--import", pathToFileURL(join(dir, "mail.mjs")).href, "server.js"], {
    env: {
      PATH: process.env.PATH, PORT: String(port), HOST: "127.0.0.1", DATA_DIR: dir, DATABASE_URL: url(),
      SECRETS_KEY, GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "secret", GOOGLE_SYNC: "off", ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  servers.push(child);
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 200; i++) {
    try {
      if ((await fetch(`${base}/api/health`)).ok) return base;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("server did not start");
}

async function q(sql, values = []) {
  const c = new pg.Client({ connectionString: url() });
  await c.connect();
  try {
    return (await c.query(sql, values)).rows;
  } finally {
    await c.end();
  }
}

const post = (base, path, body, headers = {}) =>
  fetch(`${base}${path}`, { method: "POST", headers: { "Content-Type": "application/json", Origin: base, ...headers }, body: JSON.stringify(body) });
const settle = () => new Promise((r) => setTimeout(r, 700));
const outbox = () => (existsSync(OUTBOX) ? readFileSync(OUTBOX, "utf8").trim().split("\n").map(JSON.parse) : []);
const lastCode = () => {
  const { url: u, body } = outbox().at(-1);
  if (u.includes("resend")) return JSON.parse(body).text.match(/code is (\d{8})/)[1];
  const part = body.split("Content-Type: message/rfc822\r\n\r\n")[1];
  const [head, encoded] = [part.slice(0, part.indexOf("\r\n\r\n")), part.slice(part.indexOf("\r\n\r\n") + 4)];
  const text = /base64/i.test(head) ? Buffer.from(encoded.split("\r\n--")[0], "base64").toString() : encoded;
  return text.match(/code is (\d{8})/)[1];
};
const wrong = (code) => String((Number(code) + 1) % 1e8).padStart(8, "0");
const ask = async (base, email = EMAIL) => {
  const r = await post(base, "/api/login/code", { email });
  assert.equal(r.status, 202);
  assert.deepEqual(await r.json(), { ok: true });
  await settle();
};
const redeem = (base, code, email = EMAIL) => post(base, "/api/login/code", { email, code });
const age = () => q("update cb_login_codes set sent_at = now() - interval '2 minutes'");

let base;
before(async () => {
  assert.ok(ADMIN, "Set TEST_PG_ADMIN_URL to a disposable PostgreSQL server.");
  const c = new pg.Client({ connectionString: ADMIN });
  await c.connect();
  await c.query(`create database ${DB}`);
  await c.end();
  base = await start({ LOGIN_EMAIL_FROM: "Corkboard <login@example.test>" });
  for (const email of [EMAIL, OTHER]) assert.equal((await post(base, "/api/signup", { email, password: PASSWORD })).status, 201);
});

after(async () => {
  for (const s of servers) s.kill("SIGKILL");
  const c = new pg.Client({ connectionString: ADMIN });
  await c.connect();
  await c.query(`drop database if exists ${DB} with (force)`);
  await c.end();
  rmSync(dir, { recursive: true, force: true });
});

test("no way to send, or unknown address: same reply, no code, no mail", async () => {
  await ask(base);
  await ask(base, "nobody@example.test");
  assert.equal(outbox().length, 0);
  assert.equal((await q("select * from cb_login_codes")).length, 0);
});

test("connected Gmail: code signs in once; password still works", async () => {
  const [{ id }] = await q("select id from cb_accounts where email_norm = $1", [EMAIL]);
  // The sealed format secrets.ts writes, built from whatever the app expects.
  const { seal } = await (async () => {
    process.env.SECRETS_KEY = SECRETS_KEY;
    return import("../src/lib/accounts/secrets.ts");
  })();
  await q("insert into cb_google_accounts (id, account_id, email, refresh_token, scopes) values ('g1', $1, $2, $3, $4)", [
    id, EMAIL, seal("refresh"), "https://www.googleapis.com/auth/gmail.send",
  ]);
  await ask(base);
  assert.equal(outbox().length, 1);
  const code = lastCode();
  const [row] = await q("select code_hash from cb_login_codes");
  assert.ok(!row.code_hash.includes(code));
  assert.equal((await redeem(base, code, OTHER)).status, 401, "another account can't use it");
  const results = await Promise.all([redeem(base, code), redeem(base, code)]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 401], "single use, even in parallel");
  const cookie = results.find((r) => r.status === 200).headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  assert.equal((await fetch(`${base}/api/boards`, { headers: { Cookie: cookie } })).status, 200);
  assert.equal((await post(base, "/api/login", { email: EMAIL, password: PASSWORD })).status, 200);
});

test("expiry, five tries, replacement", async () => {
  await age();
  await ask(base);
  let code = lastCode();
  await q("update cb_login_codes set expires_at = now() - interval '1 second'");
  assert.equal((await redeem(base, code)).status, 401, "expired");

  await age();
  await ask(base);
  code = lastCode();
  for (let i = 0; i < 5; i++) assert.equal((await redeem(base, wrong(code))).status, 401);
  assert.equal((await redeem(base, code)).status, 401, "locked after five tries");

  await age();
  await ask(base);
  const next = lastCode();
  assert.equal((await redeem(base, code)).status, 401, "old code replaced");
  assert.equal((await redeem(base, next)).status, 200);
});

test("send limits: one a minute, five an hour", async () => {
  await q("delete from cb_login_codes");
  const n = outbox().length;
  await ask(base);
  await ask(base);
  assert.equal(outbox().length, n + 1);
  for (let i = 0; i < 6; i++) {
    await age();
    await ask(base);
  }
  assert.equal(outbox().length, n + 5);
  await q("update cb_login_codes set window_start = now() - interval '2 hours', sent_at = now() - interval '2 minutes'");
  await ask(base);
  assert.equal(outbox().length, n + 6);
});

test("an MCP key can't read sign-in codes from mail", async () => {
  const signIn = await post(base, "/api/login", { email: EMAIL, password: PASSWORD });
  const Cookie = signIn.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  const made = await (await post(base, "/api/account/tokens", { name: "agent" }, { Cookie })).json();
  const client = new Client({ name: "t", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/api/mcp`), { requestInit: { headers: { Authorization: `Bearer ${made.token}` } } }));
  const list = await client.callTool({ name: "list_email_threads", arguments: {} });
  const reads = [];
  for (const id of ["lunch", "code", "mixed", "early", "resend", "blind"]) reads.push(await client.callTool({ name: "read_email_thread", arguments: { account: "g1", id } }));
  assert.ok(!list.isError && !reads[0].isError);
  assert.match(JSON.stringify(list), /Lunch/);
  assert.match(JSON.stringify(reads[0]), /noon/);
  assert.ok(reads.slice(1).every((r) => r.isError), "the whole thread is withheld");
  for (const out of [list, ...reads]) assert.doesNotMatch(JSON.stringify(out), /11112222|33334444|55556666|77778888|99990000|hello|Plans/);
  await client.close();
});

test("sign out everywhere cancels a pending code", async () => {
  await q("delete from cb_login_codes");
  await ask(base);
  const code = lastCode();
  const signIn = await post(base, "/api/login", { email: EMAIL, password: PASSWORD });
  const Cookie = signIn.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  assert.equal((await post(base, "/api/logout", { everywhere: true }, { Cookie })).status, 200);
  assert.equal((await redeem(base, code)).status, 401);
});

test("a Google account with another address never sends the code", async () => {
  await q("update cb_google_accounts set email = 'shared@example.test'");
  await q("delete from cb_login_codes");
  const n = outbox().length;
  await ask(base);
  assert.equal(outbox().length, n);
  await q("update cb_google_accounts set email = $1", [EMAIL]);
});

test("cross-site and bearer requests are refused; per-address limit", async () => {
  assert.equal((await post(base, "/api/login/code", { email: EMAIL }, { Origin: "https://evil.example" })).status, 403);
  assert.equal((await post(base, "/api/login/code", { email: EMAIL }, { Authorization: "Bearer x" })).status, 401);
  let status;
  for (let i = 0; i < 25; i++) status = (await post(base, "/api/login/code", { email: "nobody@example.test" })).status;
  assert.equal(status, 429);
});

test("Resend, when configured, covers accounts without Google", async () => {
  const other = await start({ RESEND_API_KEY: "test", LOGIN_EMAIL_FROM: "Corkboard <login@example.test>" });
  await ask(other, OTHER);
  assert.deepEqual(JSON.parse(outbox().at(-1).body).to, [OTHER]);
  assert.equal((await redeem(other, lastCode(), OTHER)).status, 200);
});
