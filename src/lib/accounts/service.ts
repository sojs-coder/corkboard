import { hashPassword, hashSecret, isSecret, MAX_LOGIN_PASSWORD, newId, newSecret, normalizeEmail, verifyPassword } from "./core.mjs";
import { pool } from "./db";

export const SESSION_DAYS = 30;
export const MIN_PASSWORD = 10;
export const MAX_PASSWORD_INPUT = MAX_LOGIN_PASSWORD;
export const MAX_TOKENS = 20;
export const MAX_OPEN_INVITES = 20;
export const INVITE_DEFAULT_HOURS = 72;
export const INVITE_MAX_HOURS = 24 * 14;

export interface Account {
  id: string;
  email: string;
  isOwner: boolean;
}

// ---- passwords and sessions ----

/** The account for an email and password, or null. Takes as long either way. */
export async function checkLogin(emailInput: unknown, password: unknown): Promise<Account | null> {
  const email = normalizeEmail(emailInput);
  const pw = typeof password === "string" && password.length <= MAX_PASSWORD_INPUT ? password : "";
  const row = email
    ? (
        await pool().query<{ id: string; email: string; is_owner: boolean; password_hash: string }>(
          "select id, email, is_owner, password_hash from cb_accounts where email_norm = $1",
          [email],
        )
      ).rows[0]
    : undefined;
  const ok = await verifyPassword(pw, row?.password_hash);
  return ok && row ? { id: row.id, email: row.email, isOwner: row.is_owner } : null;
}

/** A new session; only its hash is stored. Returns the cookie value. */
export async function createSession(accountId: string): Promise<string> {
  const token = newSecret("session");
  // Housekeeping: this account's sessions that can never be used again.
  await pool().query("delete from cb_sessions where account_id = $1 and (expires_at < now() or revoked_at is not null)", [accountId]);
  await pool().query(
    `insert into cb_sessions (token_hash, account_id, expires_at) values ($1, $2, now() + make_interval(days => $3))`,
    [hashSecret(token), accountId, SESSION_DAYS],
  );
  return token;
}

export async function sessionAccount(token: string | undefined): Promise<Account | null> {
  if (!isSecret("session", token)) return null;
  const r = await pool().query<{ id: string; email: string; is_owner: boolean }>(
    `select a.id, a.email, a.is_owner from cb_sessions s join cb_accounts a on a.id = s.account_id
     where s.token_hash = $1 and s.revoked_at is null and s.expires_at > now()`,
    [hashSecret(token)],
  );
  const a = r.rows[0];
  return a ? { id: a.id, email: a.email, isOwner: a.is_owner } : null;
}

export async function revokeSession(token: string | undefined) {
  if (!isSecret("session", token)) return;
  await pool().query("update cb_sessions set revoked_at = now() where token_hash = $1 and revoked_at is null", [hashSecret(token)]);
}

export async function revokeAllSessions(accountId: string) {
  await pool().query("update cb_sessions set revoked_at = now() where account_id = $1 and revoked_at is null", [accountId]);
}

// ---- MCP credentials ----

export interface TokenInfo {
  id: string;
  name: string;
  hint: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

const tokenInfo = (r: { id: string; name: string; hint: string; created_at: Date; last_used_at: Date | null; revoked_at: Date | null }): TokenInfo => ({
  id: r.id,
  name: r.name,
  hint: r.hint,
  createdAt: r.created_at.toISOString(),
  lastUsedAt: r.last_used_at?.toISOString() ?? null,
  revokedAt: r.revoked_at?.toISOString() ?? null,
});

export function cleanName(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const name = input.replace(/[\u0000-\u001f\u007f]/g, " ").trim();
  return name.length >= 1 && name.length <= 60 ? name : null;
}

export async function listTokens(accountId: string): Promise<TokenInfo[]> {
  const r = await pool().query(
    "select id, name, hint, created_at, last_used_at, revoked_at from cb_tokens where account_id = $1 order by created_at desc",
    [accountId],
  );
  return r.rows.map(tokenInfo);
}

/** A new credential. The token is returned here once and never again. */
export async function createToken(accountId: string, name: string): Promise<{ token: string; info: TokenInfo } | "limit"> {
  const token = newSecret("mcp");
  const client = await pool().connect();
  try {
    await client.query("begin");
    // Serializes creation per account so the limit holds under concurrency.
    await client.query("select 1 from cb_accounts where id = $1 for update", [accountId]);
    const n = (await client.query("select count(*)::int n from cb_tokens where account_id = $1 and revoked_at is null", [accountId])).rows[0].n;
    if (n >= MAX_TOKENS) {
      await client.query("rollback");
      return "limit";
    }
    const r = await client.query(
      `insert into cb_tokens (id, account_id, name, token_hash, hint) values ($1, $2, $3, $4, $5)
       returning id, name, hint, created_at, last_used_at, revoked_at`,
      [newId(), accountId, name, hashSecret(token), `${token.slice(0, 8)}…`],
    );
    await client.query("commit");
    return { token, info: tokenInfo(r.rows[0]) };
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/** Revokes one of this account's credentials. False if it has none by that id. */
export async function revokeToken(accountId: string, id: string): Promise<boolean> {
  const r = await pool().query(
    "update cb_tokens set revoked_at = coalesce(revoked_at, now()) where account_id = $1 and id = $2",
    [accountId, id],
  );
  return (r.rowCount ?? 0) > 0;
}

/** The account a live MCP credential belongs to, found by its hash only. */
export async function tokenAccount(token: string): Promise<{ accountId: string; tokenId: string } | null> {
  if (!isSecret("mcp", token)) return null;
  const r = await pool().query<{ id: string; account_id: string }>(
    `update cb_tokens t set last_used_at = case when t.last_used_at is null or t.last_used_at < now() - interval '5 minutes'
                                                then now() else t.last_used_at end
     where t.token_hash = $1 and t.revoked_at is null
       and exists (select 1 from cb_accounts a where a.id = t.account_id)
     returning t.id, t.account_id`,
    [hashSecret(token)],
  );
  const row = r.rows[0];
  return row ? { accountId: row.account_id, tokenId: row.id } : null;
}

// ---- invites and sign-up ----

export interface InviteInfo {
  id: string;
  createdAt: string;
  expiresAt: string;
  status: "open" | "used" | "expired" | "revoked";
}

export async function listInvites(ownerId: string): Promise<InviteInfo[]> {
  const r = await pool().query<{ id: string; created_at: Date; expires_at: Date; used_at: Date | null; revoked_at: Date | null; expired: boolean }>(
    `select id, created_at, expires_at, used_at, revoked_at, expires_at <= now() as expired
     from cb_invites where created_by = $1 order by created_at desc limit 100`,
    [ownerId],
  );
  return r.rows.map((i) => ({
    id: i.id,
    createdAt: i.created_at.toISOString(),
    expiresAt: i.expires_at.toISOString(),
    status: i.used_at ? "used" : i.revoked_at ? "revoked" : i.expired ? "expired" : "open",
  }));
}

/** Owner only (checked against the database, not the caller's word). */
export async function createInvite(ownerId: string, hours: number): Promise<{ token: string; info: InviteInfo } | "forbidden" | "limit"> {
  const token = newSecret("invite");
  const client = await pool().connect();
  try {
    await client.query("begin");
    const owner = await client.query("select 1 from cb_accounts where id = $1 and is_owner for update", [ownerId]);
    if (!owner.rowCount) {
      await client.query("rollback");
      return "forbidden";
    }
    const open = (
      await client.query(
        "select count(*)::int n from cb_invites where created_by = $1 and used_at is null and revoked_at is null and expires_at > now()",
        [ownerId],
      )
    ).rows[0].n;
    if (open >= MAX_OPEN_INVITES) {
      await client.query("rollback");
      return "limit";
    }
    const r = await client.query<{ id: string; created_at: Date; expires_at: Date }>(
      `insert into cb_invites (id, token_hash, created_by, expires_at) values ($1, $2, $3, now() + make_interval(hours => $4))
       returning id, created_at, expires_at`,
      [newId(), hashSecret(token), ownerId, hours],
    );
    await client.query("commit");
    const i = r.rows[0];
    return { token, info: { id: i.id, createdAt: i.created_at.toISOString(), expiresAt: i.expires_at.toISOString(), status: "open" } };
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function revokeInvite(ownerId: string, id: string): Promise<boolean> {
  const r = await pool().query(
    `update cb_invites set revoked_at = now()
     where id = $1 and created_by = $2 and used_at is null and revoked_at is null
       and exists (select 1 from cb_accounts where id = $2 and is_owner)`,
    [id, ownerId],
  );
  return (r.rowCount ?? 0) > 0;
}

function reservedOwnerEmails(): string[] {
  const env = normalizeEmail(process.env.OWNER_EMAIL);
  return env ? [env] : [];
}

export type SignupResult = { account: Account } | { error: "invite" | "email" | "password" };

/**
 * Uses an invite and creates the account in one transaction. The invite is
 * claimed with a row lock and conditions re-checked under it, so two
 * sign-ups racing on one invite can't both succeed; if the account can't
 * be created the invite stays unused.
 */
export async function signup(inviteInput: unknown, emailInput: unknown, password: unknown): Promise<SignupResult> {
  if (!isSecret("invite", inviteInput)) return { error: "invite" };
  const email = normalizeEmail(emailInput);
  if (!email) return { error: "email" };
  if (typeof password !== "string" || password.length < MIN_PASSWORD || password.length > MAX_PASSWORD_INPUT) {
    return { error: "password" };
  }
  // Cheap check first, so a dead invite costs no password hashing. The
  // claim below re-checks everything under a row lock.
  const live = await pool().query(
    "select 1 from cb_invites where token_hash = $1 and used_at is null and revoked_at is null and expires_at > now()",
    [hashSecret(inviteInput)],
  );
  if (!live.rowCount) return { error: "invite" };
  // Hashed before the transaction, so no row lock is held during scrypt.
  const hash = await hashPassword(password);
  const client = await pool().connect();
  try {
    await client.query("begin");
    const claimed = await client.query<{ id: string }>(
      `update cb_invites set used_at = now()
       where token_hash = $1 and used_at is null and revoked_at is null and expires_at > now()
       returning id`,
      [hashSecret(inviteInput)],
    );
    if (!claimed.rowCount) {
      await client.query("rollback");
      return { error: "invite" };
    }
    // The owner's address, pinned at cutover or configured, can never be claimed.
    const reserved = await client.query<{ n: number }>(
      `select count(*)::int n from (
         select email_norm e from cb_accounts union all select owner_email_norm from cb_cutover
       ) x where e = $1`,
      [email],
    );
    if (reserved.rows[0].n > 0 || reservedOwnerEmails().includes(email)) {
      await client.query("rollback");
      return { error: "email" };
    }
    const id = newId();
    const ins = await client.query(
      `insert into cb_accounts (id, email, email_norm, password_hash, is_owner) values ($1, $2, $3, $4, false)
       on conflict (email_norm) do nothing`,
      [id, email, email, hash],
    );
    if (!ins.rowCount) {
      await client.query("rollback");
      return { error: "email" };
    }
    await client.query("update cb_invites set used_by = $1 where id = $2", [id, claimed.rows[0].id]);
    await client.query("commit");
    return { account: { id, email, isOwner: false } };
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
