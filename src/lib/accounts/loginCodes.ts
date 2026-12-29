import { randomInt, timingSafeEqual } from "node:crypto";
import { googleAccounts, googleConfigured } from "../google/auth";
import { parseFrom, send } from "../google/gmail";
import { hashSecret, normalizeEmail } from "./core.mjs";
import { pool } from "./db";
import type { Account } from "./service";

// Sign in with a one-time code sent to the account's email address.

export const CODE_MINUTES = 10;
export const CODE_SUBJECT = "Your Corkboard sign-in code";

/**
 * The one rule for what an MCP key may not see, so it can't turn into a web
 * session: a whole thread is withheld if any message in it is a code email
 * (the code subject, from an address codes are sent from), or has no sender
 * to judge that by.
 */
export async function codeThreadCheck(accountId: string): Promise<(messages: { from: string; subject: string }[]) => boolean> {
  const r = await pool().query<{ email: string }>(
    "select email from cb_accounts where id = $1 union select email from cb_google_accounts where account_id = $1",
    [accountId],
  );
  const senders = new Set(r.rows.map((x) => x.email.toLowerCase()));
  const resend = process.env.LOGIN_EMAIL_FROM;
  if (resend) senders.add(parseFrom(resend).email.toLowerCase());
  const subject = CODE_SUBJECT.toLowerCase();
  return (messages) =>
    messages.some((m) => !m.from || (senders.has(m.from.toLowerCase()) && m.subject.toLowerCase().includes(subject)));
}
const CODE_DIGITS = 8;
const CODE_TRIES = 5;
const RESEND_SECONDS = 60;
const CODES_PER_HOUR = 5;

const codeHash = (accountId: string, code: string) => hashSecret(`login-code:${accountId}:${code}`);

async function accountByEmail(input: unknown): Promise<Account | null> {
  const email = normalizeEmail(input);
  if (!email) return null;
  const r = await pool().query<{ id: string; email: string; is_owner: boolean }>(
    "select id, email, is_owner from cb_accounts where email_norm = $1",
    [email],
  );
  const a = r.rows[0];
  return a ? { id: a.id, email: a.email, isOwner: a.is_owner } : null;
}

/**
 * How to mail this account, or null if the server can't. Resend when
 * RESEND_API_KEY and LOGIN_EMAIL_FROM are set; otherwise the connected Google
 * account with the same address. Never another one: its readers could sign in.
 */
async function mailer(account: Account): Promise<((subject: string, body: string) => Promise<unknown>) | null> {
  const key = process.env.RESEND_API_KEY;
  const from = process.env.LOGIN_EMAIL_FROM;
  if (key && from) {
    return async (subject, text) => {
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify({ from, to: [account.email], subject, text }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new Error(`Resend answered ${res.status}`);
    };
  }
  if (!googleConfigured()) return null;
  const google = (await googleAccounts(account.id)).find(
    (g) => normalizeEmail(g.email) === normalizeEmail(account.email) && g.scopes.some((s) => s.endsWith("/gmail.send")),
  );
  return google ? (subject, body) => send(account.id, google, { to: account.email, subject, body }) : null;
}

/**
 * Emails a new code, replacing any earlier one. Does nothing for an unknown
 * address, without a way to send, or past the send limits. Callers don't
 * wait for it, so the reply can't show which of these happened.
 */
export async function sendLoginCode(email: unknown): Promise<void> {
  const account = await accountByEmail(email);
  if (!account) return;
  const deliver = await mailer(account);
  if (!deliver) {
    console.warn("accounts: a sign-in code was asked for, but there's no way to email that account");
    return;
  }
  const code = String(randomInt(10 ** CODE_DIGITS)).padStart(CODE_DIGITS, "0");
  const r = await pool().query(
    `insert into cb_login_codes as c (account_id, code_hash, expires_at)
     values ($1, $2, now() + make_interval(mins => $3))
     on conflict (account_id) do update set
       code_hash = excluded.code_hash, expires_at = excluded.expires_at, attempts = 0, sent_at = now(),
       window_start = case when c.window_start < now() - interval '1 hour' then now() else c.window_start end,
       sends = case when c.window_start < now() - interval '1 hour' then 1 else c.sends + 1 end
     where c.sent_at < now() - make_interval(secs => $4)
       and (c.window_start < now() - interval '1 hour' or c.sends < $5)`,
    [account.id, codeHash(account.id, code), CODE_MINUTES, RESEND_SECONDS, CODES_PER_HOUR],
  );
  if (!r.rowCount) return;
  await deliver(
    CODE_SUBJECT,
    `Your Corkboard sign-in code is ${code}\n\nIt works once and expires in ${CODE_MINUTES} minutes. If you didn't ask for it, ignore this email.\n`,
  );
}

/** The account for an email and its live code, using the code up. Null otherwise. */
export async function redeemLoginCode(email: unknown, input: unknown): Promise<Account | null> {
  const code = typeof input === "string" ? input.replace(/\s/g, "") : "";
  if (code.length !== CODE_DIGITS || !/^\d+$/.test(code)) return null;
  const account = await accountByEmail(email);
  if (!account) return null;
  // Counts the try before comparing, so parallel guesses can't exceed the limit.
  const r = await pool().query<{ code_hash: string }>(
    `update cb_login_codes set attempts = attempts + 1
     where account_id = $1 and code_hash <> '' and expires_at > now() and attempts < $2 returning code_hash`,
    [account.id, CODE_TRIES],
  );
  const want = Buffer.from(r.rows[0]?.code_hash ?? "");
  const got = Buffer.from(codeHash(account.id, code));
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  // Single use: only one of two simultaneous redemptions clears the hash.
  const used = await pool().query("update cb_login_codes set code_hash = '' where account_id = $1 and code_hash = $2", [
    account.id,
    got.toString(),
  ]);
  return used.rowCount ? account : null;
}
