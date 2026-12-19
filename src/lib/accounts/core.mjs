// Shared by the app (through core.d.mts), the cutover command in
// scripts/accounts.mjs and the tests. Plain JavaScript with only Node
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
export const TOKEN_PREFIX = { session: "v2.", mcp: "cbm_", invite: "cbi_" };
const TOKEN_RE = {
  session: /^v2\.[A-Za-z0-9_-]{43}$/,
  mcp: /^cbm_[A-Za-z0-9_-]{43}$/,
  invite: /^cbi_[A-Za-z0-9_-]{43}$/,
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
 * Tables for accounts mode. All live in one namespace (cb_*) next to the
 * legacy board_* tables, which the cutover copies from and never changes.
 * Every board row carries account_id in its primary key, so the same
 * item, string or file id can exist in two accounts without touching.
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
create table if not exists cb_items (
  account_id text not null references cb_accounts(id) on delete cascade,
  id text not null,
  data jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (account_id, id)
);
create table if not exists cb_links (
  account_id text not null,
  id text not null,
  from_id text not null,
  to_id text not null,
  color text not null default 'red',
  primary key (account_id, id),
  foreign key (account_id, from_id) references cb_items(account_id, id) on delete cascade,
  foreign key (account_id, to_id) references cb_items(account_id, id) on delete cascade
);
create table if not exists cb_files (
  account_id text not null references cb_accounts(id) on delete cascade,
  id text not null,
  name text not null,
  mime text not null,
  size bigint not null,
  data bytea not null,
  created_at timestamptz not null default now(),
  primary key (account_id, id)
);
create table if not exists cb_meta (
  account_id text not null references cb_accounts(id) on delete cascade,
  key text not null,
  value text not null,
  primary key (account_id, key)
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
