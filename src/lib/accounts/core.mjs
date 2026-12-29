// Shared by the app (through core.d.mts), the cutover in cutover.mjs (run
// at server start and by scripts/accounts.mjs) and the tests. Plain JavaScript with only Node
// built-ins, so the command runs with `node` where the app is deployed
// without a TypeScript toolchain.
import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";

// scrypt cost: N = 2^15, r = 8, p = 1 (32 MiB, roughly 50-100 ms per hash).
// Stored with the hash, so the cost can be raised later without breaking
// existing passwords.
const N = 1 << 15;
const R = 8;
const P = 1;
const KEYLEN = 32;
const MAXMEM = 64 * 1024 * 1024;
export const MAX_PASSWORD = 1024;
/**
 * Longest password sign-in accepts (JavaScript string length). Sign-up and
 * the owner bootstrap in scripts/accounts.mjs check this same bound, so no
 * account can be created with a password that can't be used to sign in.
 */
export const MAX_LOGIN_PASSWORD = 200;

function scryptAsync(password, salt, keylen, opts) {
  return new Promise((resolve, reject) =>
    scrypt(password, salt, keylen, opts, (err, key) => (err ? reject(err) : resolve(key))),
  );
}

/** `scrypt$N$r$p$salt$hash` with a fresh 16-byte salt. */
export async function hashPassword(password) {
  if (typeof password !== "string" || !password || password.length > MAX_PASSWORD) {
    throw new Error("password must be a non-empty string");
  }
  const salt = randomBytes(16);
  const key = await scryptAsync(password.normalize("NFC"), salt, KEYLEN, { N, r: R, p: P, maxmem: MAXMEM });
  return `scrypt$${N}$${R}$${P}$${salt.toString("base64url")}$${key.toString("base64url")}`;
}

// Verified against when an email is unknown, so the reply takes as long.
let dummy;

/** Constant-time check. False for anything malformed, never throws on bad input. */
export async function verifyPassword(password, stored) {
  if (typeof password !== "string" || password.length > MAX_PASSWORD) password = "";
  if (typeof stored !== "string") {
    dummy ??= await hashPassword(randomBytes(24).toString("base64url"));
    await verifyPassword(password, dummy);
    return false;
  }
  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const [n, r, p] = parts.slice(1, 4).map(Number);
  if (![n, r, p].every((v) => Number.isInteger(v) && v > 0) || n > 1 << 20 || r > 32 || p > 16) return false;
  const salt = Buffer.from(parts[4], "base64url");
  const want = Buffer.from(parts[5], "base64url");
  if (salt.length < 16 || want.length < 16) return false;
  const got = await scryptAsync(password.normalize("NFC"), salt, want.length, { N: n, r, p, maxmem: Math.max(MAXMEM, 256 * n * r) });
  return timingSafeEqual(got, want);
}

/**
 * Emails are compared in one form: Unicode NFKC, trimmed, lower-cased.
 * Only printable ASCII is accepted, so look-alike letters can't make a
 * second address that reads as the owner's. Returns null when not an email.
 */
export function normalizeEmail(input) {
  if (typeof input !== "string") return null;
  const e = input.normalize("NFKC").trim().toLowerCase().normalize("NFKC");
  if (e.length < 3 || e.length > 254) return null;
  if (!/^[\x21-\x7e]+$/.test(e)) return null;
  if (!/^[^@]+@[^@]+\.[^@.]+$/.test(e)) return null;
  return e;
}

/** High-entropy secrets: a kind prefix and 32 random bytes. */
export const TOKEN_PREFIX = { session: "v2.", mcp: "cbm_" };
const TOKEN_RE = {
  session: /^v2\.[A-Za-z0-9_-]{43}$/,
  mcp: /^cbm_[A-Za-z0-9_-]{43}$/,
};

export function newSecret(kind) {
  return `${TOKEN_PREFIX[kind]}${randomBytes(32).toString("base64url")}`;
}

export function isSecret(kind, value) {
  return typeof value === "string" && TOKEN_RE[kind].test(value);
}

/**
 * Secrets are stored only as SHA-256. They carry 256 random bits, so a
 * plain hash is enough (no salt or slow hash needed, unlike passwords).
 */
export function hashSecret(value) {
  return createHash("sha256").update(value).digest("hex");
}

export function newId() {
  return randomBytes(16).toString("base64url");
}

/**
 * Serializes schema setup, the upgrade below and the cutover against one
 * database, across every instance and the command line. Any fixed number.
 */
export const LOCK_KEY = 727_211_403;

/**
 * Tables for accounts mode. All live in one namespace (cb_*) next to the
 * legacy board_* tables, which the cutover copies from and never changes.
 * Board content is keyed by board: board_id is part of every content
 * primary and foreign key, so the same item, string or file id can exist on
 * two boards without touching. Accounts reach boards only through
 * cb_board_members.
 *
 * Every statement is idempotent. On a database from before boards existed,
 * the content tables already exist keyed by account_id and are left alone
 * here; upgradeToBoards() converts them.
 */
export const ACCOUNTS_SCHEMA = `
create table if not exists cb_accounts (
  id text primary key,
  email text not null,
  email_norm text not null unique,
  password_hash text not null,
  is_owner boolean not null default false,
  created_at timestamptz not null default now()
);
create unique index if not exists cb_accounts_one_owner on cb_accounts (is_owner) where is_owner;
create table if not exists cb_sessions (
  token_hash text primary key,
  account_id text not null references cb_accounts(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz
);
create index if not exists cb_sessions_account on cb_sessions (account_id);
-- Emailed sign-in codes: one live code per account, plus its send limits.
create table if not exists cb_login_codes (
  account_id text primary key references cb_accounts(id) on delete cascade,
  code_hash text not null,
  expires_at timestamptz not null,
  attempts int not null default 0,
  sent_at timestamptz not null default now(),
  window_start timestamptz not null default now(),
  sends int not null default 1
);
create table if not exists cb_invites (
  id text primary key,
  token_hash text not null unique,
  created_by text not null references cb_accounts(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz,
  used_by text references cb_accounts(id) on delete set null,
  revoked_at timestamptz
);
create table if not exists cb_tokens (
  id text primary key,
  account_id text not null references cb_accounts(id) on delete cascade,
  name text not null,
  token_hash text not null unique,
  hint text not null,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);
create index if not exists cb_tokens_account on cb_tokens (account_id);
create table if not exists cb_boards (
  id text primary key,
  name text not null,
  created_by text not null references cb_accounts(id) on delete cascade,
  created_at timestamptz not null default now()
);
create table if not exists cb_board_members (
  board_id text not null references cb_boards(id) on delete cascade,
  account_id text not null references cb_accounts(id) on delete cascade,
  role text not null check (role in ('owner', 'editor')),
  joined_at timestamptz not null default now(),
  primary key (board_id, account_id)
);
create index if not exists cb_board_members_account on cb_board_members (account_id);
create unique index if not exists cb_board_members_one_owner on cb_board_members (board_id) where role = 'owner';
create table if not exists cb_share_codes (
  id text primary key,
  board_id text not null references cb_boards(id) on delete cascade,
  code_hash text not null unique,
  hint text not null,
  created_by text not null references cb_accounts(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz
);
create index if not exists cb_share_codes_board on cb_share_codes (board_id);
create table if not exists cb_items (
  board_id text not null references cb_boards(id) on delete cascade,
  id text not null,
  data jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (board_id, id)
);
create table if not exists cb_links (
  board_id text not null,
  id text not null,
  from_id text not null,
  to_id text not null,
  color text not null default 'red',
  primary key (board_id, id),
  foreign key (board_id, from_id) references cb_items(board_id, id) on delete cascade,
  foreign key (board_id, to_id) references cb_items(board_id, id) on delete cascade
);
create table if not exists cb_files (
  board_id text not null references cb_boards(id) on delete cascade,
  id text not null,
  name text not null,
  mime text not null,
  size bigint not null,
  data bytea not null,
  created_at timestamptz not null default now(),
  primary key (board_id, id)
);
-- With a storage bucket the bytes live there and data is null.
alter table cb_files alter column data drop not null;
alter table cb_boards add column if not exists github text[] not null default '{}';
alter table cb_accounts add column if not exists github_token text;
alter table cb_accounts add column if not exists github_login text;
alter table cb_boards add column if not exists color text not null default '#9bc7ff';
create table if not exists cb_tasks (
  id text primary key,
  account_id text not null references cb_accounts(id) on delete cascade,
  board_id text references cb_boards(id) on delete cascade,
  item_id text,
  title text not null,
  status text not null default 'todo' check (status in ('todo', 'doing', 'done')),
  due date,
  hard_due date,
  people jsonb not null default '[]',
  src text not null default 'you',
  fields jsonb not null default '{}',
  github jsonb,
  google jsonb,
  position double precision not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists cb_tasks_board on cb_tasks (board_id);
create index if not exists cb_tasks_account on cb_tasks (account_id);
alter table cb_tasks add column if not exists notes text not null default '';
alter table cb_tasks add column if not exists attachments jsonb not null default '[]';
create table if not exists cb_columns (
  id text primary key,
  scope text not null,
  account_id text not null references cb_accounts(id) on delete cascade,
  name text not null,
  type text not null,
  options jsonb not null default '[]',
  position double precision not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists cb_columns_scope on cb_columns (scope);
create table if not exists cb_people_fields (
  account_id text not null references cb_accounts(id) on delete cascade,
  person_key text not null,
  fields jsonb not null default '{}',
  primary key (account_id, person_key)
);
create table if not exists cb_google_accounts (
  id text primary key,
  account_id text not null references cb_accounts(id) on delete cascade,
  email text not null,
  refresh_token text not null,
  scopes text not null default '',
  created_at timestamptz not null default now(),
  unique (account_id, email)
);
create table if not exists cb_routines (
  board_id text primary key references cb_boards(id) on delete cascade,
  repo text not null,
  fire_url text not null,
  token text not null
);
alter table cb_routines add column if not exists prompt text not null default '';
create table if not exists cb_code_sessions (
  id text primary key,
  account_id text not null references cb_accounts(id) on delete cascade,
  board_id text references cb_boards(id) on delete cascade,
  task_id text references cb_tasks(id) on delete set null,
  repo text,
  issue integer,
  session_id text not null,
  url text not null,
  created_at timestamptz not null default now()
);
create index if not exists cb_code_sessions_account on cb_code_sessions (account_id);
-- A task's own board: listed under its parent board, opened from the task.
alter table cb_boards add column if not exists task_id text references cb_tasks(id) on delete set null;
alter table cb_boards add column if not exists parent_id text references cb_boards(id) on delete set null;
create unique index if not exists cb_boards_task on cb_boards (task_id) where task_id is not null;
create table if not exists cb_person_activity (
  account_id text not null references cb_accounts(id) on delete cascade,
  email text not null,
  last_at timestamptz,
  last_subject text not null default '',
  last_thread_id text,
  google_account_id text,
  direction text,
  threads integer not null default 0,
  capped boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (account_id, email)
);
create table if not exists cb_meta (
  board_id text not null references cb_boards(id) on delete cascade,
  key text not null,
  value text not null,
  primary key (board_id, key)
);
create table if not exists cb_cutover (
  id int primary key check (id = 1),
  owner_account_id text not null references cb_accounts(id),
  owner_email_norm text not null,
  applied_at timestamptz not null,
  fenced boolean not null,
  rolled_back_at timestamptz,
  source_counts jsonb not null
);
`;

const CONTENT_TABLES = ["cb_items", "cb_links", "cb_files", "cb_meta"];
const quoteIdent = (name) => `"${String(name).replace(/"/g, '""')}"`;

/**
 * Converts content keyed by account (account_id) to content keyed by board
 * (board_id). Each account gets a board whose id IS the account id, named
 * "My board", with the account as owner, so every existing row already
 * names its board and no content row is deleted, copied or rewritten: the
 * column is renamed (primary keys and the link foreign keys follow the
 * rename) and the foreign key to cb_accounts is swapped for one to
 * cb_boards. Returns true if anything changed; a no-op once done.
 *
 * The caller holds a transaction and pg_advisory_xact_lock(LOCK_KEY), and
 * has run ACCOUNTS_SCHEMA in it.
 */
export async function upgradeToBoards(c) {
  const r = await c.query(
    `select table_name from information_schema.columns
     where table_schema = current_schema() and column_name = 'account_id' and table_name = any($1::text[])`,
    [CONTENT_TABLES],
  );
  const old = new Set(r.rows.map((x) => x.table_name));
  if (!old.size) return false;
  // All four at once, in one fixed order, before anything else touches them.
  await c.query(`lock table ${CONTENT_TABLES.join(", ")} in access exclusive mode`);
  await c.query(
    `insert into cb_boards (id, name, created_by, created_at)
     select a.id, 'My board', a.id, a.created_at from cb_accounts a
     on conflict (id) do nothing`,
  );
  await c.query(
    `insert into cb_board_members (board_id, account_id, role, joined_at)
     select a.id, a.id, 'owner', a.created_at from cb_accounts a
     join cb_boards b on b.id = a.id and b.created_by = a.id
     on conflict (board_id, account_id) do nothing`,
  );
  for (const t of CONTENT_TABLES) {
    if (!old.has(t)) continue;
    const fks = await c.query(
      "select conname from pg_constraint where conrelid = $1::regclass and contype = 'f' and confrelid = 'cb_accounts'::regclass",
      [t],
    );
    for (const { conname } of fks.rows) await c.query(`alter table ${t} drop constraint ${quoteIdent(conname)}`);
    await c.query(`alter table ${t} rename column account_id to board_id`);
    // cb_links reaches cb_boards through its (board_id, from_id/to_id) keys into cb_items.
    if (t !== "cb_links") {
      await c.query(`alter table ${t} add constraint ${t}_board_id_fkey foreign key (board_id) references cb_boards(id) on delete cascade`);
    }
  }
  return true;
}

/** Creates or upgrades the accounts tables. Same preconditions as upgradeToBoards. */
export async function ensureSchema(c) {
  await c.query(ACCOUNTS_SCHEMA);
  return upgradeToBoards(c);
}

/** "board_id" once upgraded, "account_id" before, null if cb_items doesn't exist. */
export async function contentKey(c) {
  const r = await c.query(
    `select column_name from information_schema.columns
     where table_schema = current_schema() and table_name = 'cb_items' and column_name in ('board_id', 'account_id')`,
  );
  return r.rows[0]?.column_name ?? null;
}

/** The legacy tables, exactly as PostgresStore creates them. */
export const LEGACY_SCHEMA = `
create table if not exists board_items (
  id text primary key,
  data jsonb not null,
  updated_at timestamptz not null default now()
);
create table if not exists board_links (
  id text primary key,
  from_id text not null references board_items(id) on delete cascade,
  to_id text not null references board_items(id) on delete cascade,
  color text not null default 'red'
);
create table if not exists board_files (
  id text primary key,
  name text not null,
  mime text not null,
  size bigint not null,
  data bytea not null,
  created_at timestamptz not null default now()
);
create table if not exists board_meta (
  key text primary key,
  value text not null
);
`;
