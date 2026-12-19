#!/usr/bin/env node
// Accounts cutover for the Postgres backend. Run it by hand, where the app
// is deployed (it reads DATABASE_URL, OWNER_EMAIL and AUTH_PASSWORD from
// its own environment); nothing runs it automatically.
//
//   node scripts/accounts.mjs status             read-only report
//   node scripts/accounts.mjs migrate            dry run: read-only counts and checks
//   node scripts/accounts.mjs migrate --apply    copy the board to the owner account and freeze the legacy tables
//   node scripts/accounts.mjs rollback           dry run: what a rollback would leave behind
//   node scripts/accounts.mjs rollback --apply   unfreeze the legacy tables (data in cb_* is kept)
//
// It never prints, logs or stores the owner's email or password. See
// docs/accounts-cutover.md for the full procedure.
import pg from "pg";
import { ACCOUNTS_SCHEMA, LEGACY_SCHEMA, MAX_LOGIN_PASSWORD, hashPassword, newId, normalizeEmail } from "../src/lib/accounts/core.mjs";

// Any fixed number: serializes cutover runs against one database.
const LOCK_KEY = 727_211_403;
const LEGACY = ["board_items", "board_links", "board_files", "board_meta"];

const FENCE_SQL = `
create or replace function cb_legacy_frozen() returns trigger language plpgsql as $$
begin
  raise exception 'corkboard: the legacy board is read-only after the accounts cutover' using errcode = '55000';
end $$;
${LEGACY.map(
  (t) => `drop trigger if exists cb_legacy_fence on ${t};
create trigger cb_legacy_fence before insert or update or delete or truncate on ${t}
  for each statement execute function cb_legacy_frozen();`,
).join("\n")}
`;
const UNFENCE_SQL = LEGACY.map((t) => `drop trigger if exists cb_legacy_fence on ${t};`).join("\n");

class Refused extends Error {}

function out(line) {
  process.stdout.write(`${line}\n`);
}

async function exists(c, table) {
  const r = await c.query("select to_regclass($1) is not null as ok", [table]);
  return r.rows[0].ok;
}

/** Counts and a content digest of the legacy board. Read-only. */
async function legacyCounts(c) {
  if (!(await exists(c, "board_items"))) return { items: 0, links: 0, files: 0, fileBytes: 0, meta: 0, seeded: false, present: false };
  const q = async (sql) => (await c.query(sql)).rows[0];
  const items = await q("select count(*)::int n from board_items");
  const links = await q("select count(*)::int n from board_links");
  const files = await q("select count(*)::int n, coalesce(sum(octet_length(data)), 0)::bigint b from board_files");
  const meta = await q("select count(*)::int n, bool_or(key = 'seeded') s from board_meta");
  // Items that point at a file the board doesn't hold (kept as they are, reported only).
  const orphanRefs = await q(
    "select count(*)::int n from board_items i where i.data ? 'fileId' and not exists (select 1 from board_files f where f.id = i.data->>'fileId')",
  );
  return {
    present: true,
    items: items.n,
    links: links.n,
    files: files.n,
    fileBytes: Number(files.b),
    meta: meta.n,
    seeded: !!meta.s,
    itemsWithMissingFile: orphanRefs.n,
  };
}

async function cutoverRow(c) {
  if (!(await exists(c, "cb_cutover"))) return null;
  const r = await c.query("select owner_account_id, owner_email_norm, applied_at, fenced, rolled_back_at, source_counts from cb_cutover where id = 1");
  return r.rows[0] ?? null;
}

/**
 * Differences between the legacy board and the owner's copy, per table, in
 * both directions. Every column is compared, file bytes by MD5 and length.
 * All zeros means the copy is exact.
 */
async function compare(c, owner) {
  const pairs = {
    items: [
      "select id, data, updated_at from board_items",
      "select id, data, updated_at from cb_items where account_id = $1",
    ],
    links: [
      "select id, from_id, to_id, color from board_links",
      "select id, from_id, to_id, color from cb_links where account_id = $1",
    ],
    files: [
      "select id, name, mime, size, md5(data) h, octet_length(data) len, created_at from board_files",
      "select id, name, mime, size, md5(data) h, octet_length(data) len, created_at from cb_files where account_id = $1",
    ],
    meta: ["select key, value from board_meta", "select key, value from cb_meta where account_id = $1"],
  };
  const diff = {};
  for (const [name, [legacy, copy]] of Object.entries(pairs)) {
    const missing = await c.query(`select count(*)::int n from (${legacy} except ${copy}) x`, [owner]);
    const extra = await c.query(`select count(*)::int n from (${copy} except ${legacy}) x`, [owner]);
    diff[name] = { missingFromCopy: missing.rows[0].n, notInLegacy: extra.rows[0].n };
  }
  return diff;
}

const clean = (diff) => Object.values(diff).every((d) => d.missingFromCopy === 0 && d.notInLegacy === 0);

function ownerEmail() {
  const raw = process.env.OWNER_EMAIL;
  if (!raw) throw new Refused("OWNER_EMAIL is not set. Set it where this command runs (it is never printed).");
  const norm = normalizeEmail(raw);
  if (!norm) throw new Refused("OWNER_EMAIL is not a usable email address (printable ASCII, one @, a domain with a dot).");
  return { norm };
}

function ownerPassword() {
  const p = process.env.AUTH_PASSWORD;
  if (!p) throw new Refused("AUTH_PASSWORD is not set where this command runs. It becomes the owner's password, hashed here.");
  // Sign-in refuses longer input, so an owner made from it could never sign in.
  if (p.length > MAX_LOGIN_PASSWORD) {
    throw new Refused(`AUTH_PASSWORD is longer than ${MAX_LOGIN_PASSWORD} characters, the most sign-in accepts. Nothing changed. Set a shorter AUTH_PASSWORD (and sign in with it) before the cutover.`);
  }
  return p;
}

async function status(c) {
  const row = await cutoverRow(c);
  const legacy = await legacyCounts(c);
  out(`legacy board: ${JSON.stringify(legacy)}`);
  if (!row) {
    out("cutover: not applied (no owner pinned)");
    return 0;
  }
  const accounts = (await c.query("select count(*)::int n from cb_accounts")).rows[0].n;
  const owned = (
    await c.query(
      `select (select count(*)::int from cb_items where account_id = $1) items,
              (select count(*)::int from cb_links where account_id = $1) links,
              (select count(*)::int from cb_files where account_id = $1) files`,
      [row.owner_account_id],
    )
  ).rows[0];
  const fence = (await c.query("select count(*)::int n from pg_trigger where tgname = 'cb_legacy_fence'")).rows[0].n;
  out(`cutover: applied ${row.applied_at.toISOString()}, ${row.fenced ? "complete (legacy tables frozen)" : `rolled back ${row.rolled_back_at?.toISOString()}`}`);
  out(`owner pinned: yes; OWNER_EMAIL ${process.env.OWNER_EMAIL ? (normalizeEmail(process.env.OWNER_EMAIL) === row.owner_email_norm ? "matches" : "DOES NOT match") : "not set here"}`);
  out(`accounts: ${accounts}; owner board now: ${JSON.stringify(owned)}; copied at cutover: ${JSON.stringify(row.source_counts)}`);
  out(`legacy fence triggers: ${fence} of ${LEGACY.length}`);
  return 0;
}

async function migrate(c, apply) {
  if (!apply) {
    // Read-only transaction: the dry run can't write even by mistake.
    await c.query("begin transaction read only");
    try {
      const row = await cutoverRow(c);
      const legacy = await legacyCounts(c);
      out(`dry run (nothing will change)`);
      out(`legacy board to copy: ${JSON.stringify(legacy)}`);
      const { norm } = ownerEmail();
      ownerPassword();
      if (!row) {
        if (await exists(c, "cb_accounts")) {
          const taken = (await c.query("select count(*)::int n from cb_accounts")).rows[0].n;
          if (taken) throw new Refused(`cb_accounts already holds ${taken} account(s) but no owner is pinned. Investigate before applying.`);
        }
        out("would: create cb_* tables, create the owner account from OWNER_EMAIL with AUTH_PASSWORD hashed (scrypt),");
        out("       copy every item, string, file (bytes and metadata) and meta row unchanged, verify the copy,");
        out("       pin the owner and freeze the legacy tables, all in one transaction.");
        return 0;
      }
      if (row.owner_email_norm !== norm) throw new Refused("OWNER_EMAIL does not match the pinned owner. The owner can't be changed by this command.");
      if (row.fenced) {
        out(`already applied at ${row.applied_at.toISOString()}; --apply would change nothing.`);
        return 0;
      }
      const diff = await compare(c, row.owner_account_id);
      out(`rolled back earlier; legacy vs owner copy: ${JSON.stringify(diff)}`);
      out(clean(diff) ? "would: freeze the legacy tables again and mark the cutover complete." : "--apply would refuse: the legacy board and the owner's copy differ (see docs/accounts-cutover.md).");
      return clean(diff) ? 0 : 1;
    } finally {
      await c.query("rollback");
    }
  }

  const { norm } = ownerEmail();
  const password = ownerPassword();
  await c.query("begin");
  try {
    await c.query("select pg_advisory_xact_lock($1)", [LOCK_KEY]);
    await c.query(LEGACY_SCHEMA);
    await c.query(ACCOUNTS_SCHEMA);
    // Running app instances keep reading; their writes wait for this transaction.
    await c.query(`lock table ${LEGACY.join(", ")} in share row exclusive mode`);
    const row = await cutoverRow(c);

    if (row) {
      if (row.owner_email_norm !== norm) throw new Refused("OWNER_EMAIL does not match the pinned owner. Nothing changed.");
      if (row.fenced) {
        await c.query(FENCE_SQL); // make sure the fence is still in place
        await c.query("commit");
        out(`already applied at ${row.applied_at.toISOString()}; owner and data unchanged.`);
        return 0;
      }
      // Rolled back earlier: re-freeze only if nothing diverged since.
      const diff = await compare(c, row.owner_account_id);
      if (!clean(diff)) {
        throw new Refused(`the legacy board and the owner's copy differ ${JSON.stringify(diff)}. Nothing changed. See docs/accounts-cutover.md.`);
      }
      await c.query(FENCE_SQL);
      await c.query("update cb_cutover set fenced = true, rolled_back_at = null where id = 1");
      await c.query("commit");
      out("re-applied: legacy tables frozen again; owner and password unchanged.");
      return 0;
    }

    const others = (await c.query("select count(*)::int n from cb_accounts")).rows[0].n;
    if (others) throw new Refused(`cb_accounts already holds ${others} account(s) but no owner is pinned. Nothing changed.`);
    const source = await legacyCounts(c);
    const owner = newId();
    const hash = await hashPassword(password);
    await c.query(
      "insert into cb_accounts (id, email, email_norm, password_hash, is_owner) values ($1, $2, $3, $4, true)",
      [owner, norm, norm, hash],
    );
    await c.query("insert into cb_items (account_id, id, data, updated_at) select $1, id, data, updated_at from board_items", [owner]);
    await c.query("insert into cb_links (account_id, id, from_id, to_id, color) select $1, id, from_id, to_id, color from board_links", [owner]);
    await c.query(
      "insert into cb_files (account_id, id, name, mime, size, data, created_at) select $1, id, name, mime, size, data, created_at from board_files",
      [owner],
    );
    await c.query("insert into cb_meta (account_id, key, value) select $1, key, value from board_meta", [owner]);
    const diff = await compare(c, owner);
    if (!clean(diff)) throw new Refused(`verification failed ${JSON.stringify(diff)}. Nothing changed.`);
    await c.query(
      "insert into cb_cutover (id, owner_account_id, owner_email_norm, applied_at, fenced, source_counts) values (1, $1, $2, now(), true, $3)",
      [owner, norm, JSON.stringify(source)],
    );
    await c.query(FENCE_SQL);
    await c.query("commit");
    out(`applied: ${JSON.stringify(source)} copied to the owner account and verified; legacy tables frozen.`);
    return 0;
  } catch (err) {
    await c.query("rollback").catch(() => {});
    throw err;
  }
}

async function rollback(c, apply) {
  await c.query(apply ? "begin" : "begin transaction read only");
  try {
    if (apply) await c.query("select pg_advisory_xact_lock($1)", [LOCK_KEY]);
    const row = await cutoverRow(c);
    if (!row) throw new Refused("no cutover has been applied; nothing to roll back.");
    if (!row.fenced) {
      out(`already rolled back at ${row.rolled_back_at?.toISOString()}; nothing to do.`);
      await c.query("rollback");
      return 0;
    }
    const diff = await compare(c, row.owner_account_id);
    const others = (await c.query("select count(*)::int n from cb_accounts where not is_owner")).rows[0].n;
    out(`owner changes since cutover that the legacy board does not have: ${JSON.stringify(diff)}`);
    out(`other accounts that lose access while rolled back: ${others}`);
    out("rolling back makes the legacy tables writable again; everything in cb_* stays where it is.");
    if (!apply) {
      out("dry run: nothing changed. Turn ACCOUNTS_MODE off on every instance before --apply.");
      await c.query("rollback");
      return 0;
    }
    await c.query(UNFENCE_SQL);
    await c.query("update cb_cutover set fenced = false, rolled_back_at = now() where id = 1");
    await c.query("commit");
    out("rolled back: legacy tables writable again.");
    return 0;
  } catch (err) {
    await c.query("rollback").catch(() => {});
    throw err;
  }
}

async function main() {
  const [cmd, ...flags] = process.argv.slice(2);
  const apply = flags.includes("--apply");
  if (!["status", "migrate", "rollback"].includes(cmd ?? "") || flags.some((f) => f !== "--apply")) {
    out("usage: node scripts/accounts.mjs status | migrate [--apply] | rollback [--apply]");
    return 2;
  }
  const url = process.env.DATABASE_URL;
  if (!url) throw new Refused("DATABASE_URL is not set. Accounts mode needs the Postgres backend.");
  const backend = (process.env.BOARD_BACKEND ?? "postgres").toLowerCase();
  if (backend !== "postgres") throw new Refused(`BOARD_BACKEND is ${backend}; accounts mode supports only postgres.`);
  const ssl = process.env.PGSSL === "true" ? { rejectUnauthorized: false } : undefined;
  const c = new pg.Client({ connectionString: url, ssl, application_name: "corkboard-cutover" });
  await c.connect();
  try {
    if (cmd === "status") return await status(c);
    if (cmd === "migrate") return await migrate(c, apply);
    return await rollback(c, apply);
  } finally {
    await c.end();
  }
}

main().then(
  (code) => process.exit(code),
  (err) => {
    // Our own messages are safe to print; anything else only by kind, since
    // driver errors can quote parameters.
    if (err instanceof Refused) out(`refused: ${err.message}`);
    else out(`failed: ${err?.code ? `database error ${err.code}` : err?.name ?? "error"}; nothing was committed.`);
    process.exit(1);
  },
);
