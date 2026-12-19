import { randomBytes } from "node:crypto";
import { pool } from "../accounts/db";
import { canStoreTokens, seal, unseal } from "../accounts/secrets";

/**
 * Google accounts connected to a corkboard account (several allowed: work,
 * personal…). Each keeps a sealed refresh token; access tokens are fetched
 * on demand and cached in memory until a minute before they expire.
 *
 * Needs GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET (a Google Cloud OAuth
 * "Web application" client with redirect URI <origin>/api/google/callback)
 * and SECRETS_KEY.
 */

export const SCOPES = [
  "openid",
  "email",
  "https://www.googleapis.com/auth/gmail.modify",
  "https://www.googleapis.com/auth/gmail.send",
  "https://www.googleapis.com/auth/calendar.events",
  "https://www.googleapis.com/auth/calendar.readonly",
  "https://www.googleapis.com/auth/tasks",
];

export type GoogleAccount = { id: string; email: string; scopes: string[] };

export const googleConfigured = () => !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET && canStoreTokens());

export const STATE_COOKIE = "cb_google_state";
export const newState = () => randomBytes(24).toString("base64url");

export function authUrl(redirectUri: string, state: string, loginHint?: string): string {
  const q = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID ?? "",
    redirect_uri: redirectUri,
    response_type: "code",
    scope: SCOPES.join(" "),
    access_type: "offline",
    // consent every time: Google only returns a refresh token on consent.
    prompt: "consent select_account",
    include_granted_scopes: "true",
    state,
  });
  if (loginHint) q.set("login_hint", loginHint);
  return `https://accounts.google.com/o/oauth2/v2/auth?${q}`;
}

/** Trades the callback's code for tokens and saves the account. Returns its email. */
export async function finishConnect(accountId: string, code: string, redirectUri: string): Promise<string> {
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code, redirect_uri: redirectUri, grant_type: "authorization_code",
      client_id: process.env.GOOGLE_CLIENT_ID ?? "", client_secret: process.env.GOOGLE_CLIENT_SECRET ?? "",
    }),
  });
  if (!res.ok) throw new Error(`Google refused the sign-in (${res.status}).`);
  const tok = (await res.json()) as { access_token: string; refresh_token?: string; expires_in: number; scope: string };
  if (!tok.refresh_token) throw new Error("Google didn't return a refresh token. Remove corkboard's access at myaccount.google.com/permissions and connect again.");
  const info = (await (await fetch("https://openidconnect.googleapis.com/v1/userinfo", { headers: { Authorization: `Bearer ${tok.access_token}` } })).json()) as { email?: string };
  if (!info.email) throw new Error("Google didn't say which account this is.");
  const r = await pool().query<{ id: string }>(
    `insert into cb_google_accounts (id, account_id, email, refresh_token, scopes) values ($1, $2, $3, $4, $5)
     on conflict (account_id, email) do update set refresh_token = excluded.refresh_token, scopes = excluded.scopes returning id`,
    [randomBytes(12).toString("base64url"), accountId, info.email.toLowerCase(), seal(tok.refresh_token), tok.scope],
  );
  cache.set(r.rows[0].id, { token: tok.access_token, until: Date.now() + (tok.expires_in - 60) * 1000 });
  return info.email;
}

export async function googleAccounts(accountId: string): Promise<GoogleAccount[]> {
  const r = await pool().query<{ id: string; email: string; scopes: string }>(
    "select id, email, scopes from cb_google_accounts where account_id = $1 order by created_at", [accountId]);
  return r.rows.map((x) => ({ id: x.id, email: x.email, scopes: x.scopes.split(" ").filter(Boolean) }));
}

export async function removeGoogleAccount(accountId: string, id: string): Promise<boolean> {
  const r = await pool().query<{ refresh_token: string }>(
    "delete from cb_google_accounts where id = $2 and account_id = $1 returning refresh_token", [accountId, id]);
  const sealed = r.rows[0]?.refresh_token;
  cache.delete(id);
  const token = sealed && unseal(sealed);
  // Best effort: also revoke the grant at Google.
  if (token) fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(token)}`, { method: "POST" }).catch(() => {});
  return !!sealed;
}

const cache = new Map<string, { token: string; until: number }>();

/** A fresh access token for one of the account's Google accounts. */
export async function accessToken(accountId: string, googleAccountId: string): Promise<string> {
  const hit = cache.get(googleAccountId);
  if (hit && hit.until > Date.now()) return hit.token;
  const r = await pool().query<{ refresh_token: string }>(
    "select refresh_token from cb_google_accounts where id = $2 and account_id = $1", [accountId, googleAccountId]);
  const refresh = r.rows[0] && unseal(r.rows[0].refresh_token);
  if (!refresh) throw new GoogleError("That Google account isn't connected.", 404);
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      refresh_token: refresh, grant_type: "refresh_token",
      client_id: process.env.GOOGLE_CLIENT_ID ?? "", client_secret: process.env.GOOGLE_CLIENT_SECRET ?? "",
    }),
  });
  if (!res.ok) throw new GoogleError("Google sign-in expired. Reconnect this account on the Account page.", 401);
  const tok = (await res.json()) as { access_token: string; expires_in: number };
  cache.set(googleAccountId, { token: tok.access_token, until: Date.now() + (tok.expires_in - 60) * 1000 });
  return tok.access_token;
}

export class GoogleError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

/** fetch() against a Google API as one connected account; JSON in and out. Throws GoogleError on failure. */
export async function gfetch<T>(accountId: string, googleAccountId: string, url: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const { json, ...rest } = init;
  const res = await fetch(url, {
    ...rest,
    headers: {
      Authorization: `Bearer ${await accessToken(accountId, googleAccountId)}`,
      ...(json !== undefined ? { "Content-Type": "application/json" } : {}),
      ...rest.headers,
    },
    body: json !== undefined ? JSON.stringify(json) : rest.body,
  });
  if (res.status === 204) return undefined as T;
  if (!res.ok) throw new GoogleError(`Google API ${res.status}: ${(await res.text()).slice(0, 300)}`, res.status);
  return (await res.json()) as T;
}
