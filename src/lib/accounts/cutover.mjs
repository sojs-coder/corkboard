// The cutover: hands the legacy shared board (board_* tables) to the owner
// account. Runs automatically at server start (autoCutover, from setup.ts)
// and by hand through scripts/accounts.mjs. Plain JavaScript with only
// relative and node: imports, so the command runs with `node` where the app
// is deployed without a TypeScript toolchain.
//
// It never prints, logs or stores the owner's email or password.
import { ensureSchema, contentKey, hashPassword, LEGACY_SCHEMA, LOCK_KEY, MAX_LOGIN_PASSWORD, newId, normalizeEmail } from "./core.mjs";

export const LEGACY = ["board_items", "board_links", "board_files", "board_meta"];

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

/** A refusal with a message that is safe to print (never a secret). */
export class Refused extends Error {}

async function exists(c, table) {
  const r = await c.query("select to_regclass($1) is not null as ok", [table]);
  return r.rows[0].ok;
}

/** Counts and a content digest of the legacy board. Read-only. */
export async function legacyCounts(c) {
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

export async function cutoverRow(c) {
  if (!(await exists(c, "cb_cutover"))) return null;
  const r = await c.query("select owner_account_id, owner_email_norm, applied_at, fenced, rolled_back_at, source_counts from cb_cutover where id = 1");
  return r.rows[0] ?? null;
}

/**
 * Differences between the legacy board and the owner's copy, per table, in
 * both directions. Every column is compared, file bytes by MD5 and length.
 * All zeros means the copy is exact. The owner's board id is the owner's
 * account id (before the board upgrade, the account_id column held it).
 */
export async function compare(c, owner) {
  const key = (await contentKey(c)) ?? "board_id";
  const pairs = {
    items: [
      "select id, data, updated_at from board_items",
      `select id, data, updated_at from cb_items where ${key} = $1`,
    ],
    links: [
      "select id, from_id, to_id, color from board_links",
      `select id, from_id, to_id, color from cb_links where ${key} = $1`,
    ],
    files: [
      "select id, name, mime, size, md5(data) h, octet_length(data) len, created_at from board_files",
      `select id, name, mime, size, md5(data) h, octet_length(data) len, created_at from cb_files where ${key} = $1`,
    ],
    meta: ["select key, value from board_meta", `select key, value from cb_meta where ${key} = $1`],
  };
  const diff = {};
  for (const [name, [legacy, copy]] of Object.entries(pairs)) {
    const missing = await c.query(`select count(*)::int n from (${legacy} except ${copy}) x`, [owner]);
    const extra = await c.query(`select count(*)::int n from (${copy} except ${legacy}) x`, [owner]);
    diff[name] = { missingFromCopy: missing.rows[0].n, notInLegacy: extra.rows[0].n };
  }
  return diff;
}

export const clean = (diff) => Object.values(diff).every((d) => d.missingFromCopy === 0 && d.notInLegacy === 0);

/** The normalized OWNER_EMAIL, or a refusal saying what's wrong (never the value). */
export function ownerEmail(env = process.env) {
  const raw = env.OWNER_EMAIL;
  if (!raw) throw new Refused("OWNER_EMAIL is not set. Set it where this runs (it is never printed).");
  const norm = normalizeEmail(raw);
  if (!norm) throw new Refused("OWNER_EMAIL is not a usable email address (printable ASCII, one @, a domain with a dot).");
  return { norm };
}

export function ownerPassword(env = process.env) {
  const p = env.AUTH_PASSWORD;
  if (!p) throw new Refused("AUTH_PASSWORD is not set where this runs. It becomes the owner's password, hashed here.");
  // Sign-in refuses longer input, so an owner made from it could never sign in.
  if (p.length > MAX_LOGIN_PASSWORD) {
    throw new Refused(`AUTH_PASSWORD is longer than ${MAX_LOGIN_PASSWORD} characters, the most sign-in accepts. Nothing changed. Set a shorter AUTH_PASSWORD (and sign in with it) before the cutover.`);
  }
  return p;
}

/**
 * Why the owner account can't be created, or null. Accounts may already
 * exist (sign-up is open), but never one with the owner's address (it would
 * belong to whoever registered it) and never a second owner.
 */
async function ownerBlocked(c, norm) {
  if (!(await exists(c, "cb_accounts"))) return null;
  const r = await c.query(
    "select bool_or(email_norm = $1) as taken, bool_or(is_owner) as owner from cb_accounts",
    [norm],
  );
  if (r.rows[0].taken) return "an account with OWNER_EMAIL's address already exists but no owner is pinned. Investigate before applying.";
  if (r.rows[0].owner) return "an owner account already exists but no cutover is pinned. Investigate before applying.";
  return null;
}

/** Read-only report. */
export async function status(c, out, env = process.env) {
  const row = await cutoverRow(c);
  const legacy = await legacyCounts(c);
  out(`legacy board: ${JSON.stringify(legacy)}`);
  if (!row) {
    out("cutover: not applied (no owner pinned)");
    return 0;
  }
  const key = (await contentKey(c)) ?? "board_id";
  const accounts = (await c.query("select count(*)::int n from cb_accounts")).rows[0].n;
  const owned = (
    await c.query(
      `select (select count(*)::int from cb_items where ${key} = $1) items,
              (select count(*)::int from cb_links where ${key} = $1) links,
              (select count(*)::int from cb_files where ${key} = $1) files`,
      [row.owner_account_id],
    )
  ).rows[0];
  const fence = (await c.query("select count(*)::int n from pg_trigger where tgname = 'cb_legacy_fence'")).rows[0].n;
  out(`cutover: applied ${row.applied_at.toISOString()}, ${row.fenced ? "complete (legacy tables frozen)" : `rolled back ${row.rolled_back_at?.toISOString()}`}`);
  out(`owner pinned: yes; OWNER_EMAIL ${env.OWNER_EMAIL ? (normalizeEmail(env.OWNER_EMAIL) === row.owner_email_norm ? "matches" : "DOES NOT match") : "not set here"}`);
  out(`accounts: ${accounts}; owner board now: ${JSON.stringify(owned)}; copied at cutover: ${JSON.stringify(row.source_counts)}`);
  out(`legacy fence triggers: ${fence} of ${LEGACY.length}`);
  return 0;
}

/**
 * Copies the legacy board to a new owner account (its board id = its
 * account id), verifies the copy, pins the owner and freezes the legacy
 * tables, all in one transaction. Idempotent: an applied cutover is left as
 * it is; a rolled-back one is re-frozen only if nothing diverged.
 */
async function applyCutover(c, norm, password, out, { createLegacy }) {
  // Hashed before the lock is taken, so no lock is held during scrypt.
  const hash = await hashPassword(password);
  await c.query("begin");
  try {
    await c.query("select pg_advisory_xact_lock($1)", [LOCK_KEY]);
    if (createLegacy) await c.query(LEGACY_SCHEMA);
    else if (!(await exists(c, "board_items"))) {
      await c.query("rollback");
      return 0;
    }
    await ensureSchema(c);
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

    const blocked = await ownerBlocked(c, norm);
    if (blocked) throw new Refused(`${blocked} Nothing changed.`);
    const source = await legacyCounts(c);
    const owner = newId();
    await c.query(
      "insert into cb_accounts (id, email, email_norm, password_hash, is_owner) values ($1, $2, $3, $4, true)",
      [owner, norm, norm, hash],
    );
    await c.query("insert into cb_boards (id, name, created_by) values ($1, 'My board', $1)", [owner]);
    await c.query("insert into cb_board_members (board_id, account_id, role) values ($1, $1, 'owner')", [owner]);
    await c.query("insert into cb_items (board_id, id, data, updated_at) select $1, id, data, updated_at from board_items", [owner]);
    await c.query("insert into cb_links (board_id, id, from_id, to_id, color) select $1, id, from_id, to_id, color from board_links", [owner]);
    await c.query(
      "insert into cb_files (board_id, id, name, mime, size, data, created_at) select $1, id, name, mime, size, data, created_at from board_files",
      [owner],
    );
    await c.query("insert into cb_meta (board_id, key, value) select $1, key, value from board_meta", [owner]);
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

export async function migrate(c, apply, out, env = process.env) {
  if (!apply) {
    // Read-only transaction: the dry run can't write even by mistake.
    await c.query("begin transaction read only");
    try {
      const row = await cutoverRow(c);
      const legacy = await legacyCounts(c);
      out(`dry run (nothing will change)`);
      out(`legacy board to copy: ${JSON.stringify(legacy)}`);
      const { norm } = ownerEmail(env);
      ownerPassword(env);
      if (!row) {
        const blocked = await ownerBlocked(c, norm);
        if (blocked) throw new Refused(blocked);
        out("would: create or upgrade the cb_* tables, create the owner account from OWNER_EMAIL with AUTH_PASSWORD hashed (scrypt)");
        out("       and its board, copy every item, string, file (bytes and metadata) and meta row unchanged, verify the copy,");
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
  const { norm } = ownerEmail(env);
  const password = ownerPassword(env);
  return applyCutover(c, norm, password, out, { createLegacy: true });
}

export async function rollback(c, apply, out) {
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
    out(`other accounts (they keep their boards): ${others}`);
    out("rolling back makes the legacy tables writable again; everything in cb_* stays where it is.");
    if (!apply) {
      out("dry run: nothing changed. Set ACCOUNTS_MODE=off on every instance before --apply.");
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

/**
 * Server start: hands the legacy board to the owner when there is one to
 * hand over and nobody has done it yet. Never throws for a missing or bad
 * configuration; it says what's missing through `warn` and leaves the
 * legacy board alone. Database errors propagate (nothing was committed).
 */
export async function autoCutover(c, warn, env = process.env) {
  if (!(await exists(c, "board_items"))) return "no-legacy";
  if (await cutoverRow(c)) return "done";
  let norm, password;
  try {
    ({ norm } = ownerEmail(env));
    password = ownerPassword(env);
  } catch (err) {
    if (!(err instanceof Refused)) throw err;
    warn(`the old shared board was found but not handed over: ${err.message} Set OWNER_EMAIL and AUTH_PASSWORD and restart to give it to the owner account.`);
    return "skipped";
  }
  try {
    await applyCutover(c, norm, password, (m) => console.log(`accounts: cutover ${m}`), { createLegacy: false });
    return "applied";
  } catch (err) {
    if (!(err instanceof Refused)) throw err;
    warn(`the old shared board was not handed over: ${err.message}`);
    return "skipped";
  }
}
