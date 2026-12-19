import type { RequestHandler } from "./$types";
import { ACCOUNT_COOKIE, accountCookieOptions, CLEAR_CACHE, strictSameOrigin, unavailable } from "#lib/access";
import { accountsConfig } from "#lib/accounts/config";
import { accountsReady } from "#lib/accounts/db";
import { createSession, MIN_PASSWORD, signup } from "#lib/accounts/service";
import { sessionCookie } from "#lib/auth";
import { allowed, clientIp, hit, tooMany } from "#lib/ratelimit";

const WINDOW = 15 * 60 * 1000;

const MESSAGES = {
  invite: "This invite can't be used. Ask for a new one.",
  email: "That email can't be used here.",
  password: `Choose a password of at least ${MIN_PASSWORD} characters.`,
};

/** Invite-only: there is no way to make an account without a live invite. */
export const POST: RequestHandler = async ({ request: req, cookies: jar }) => {
  const cfg = accountsConfig();
  if (cfg.mode === "off") return Response.json({ error: "Not found" }, { status: 404 });
  if (cfg.mode !== "on" || !(await accountsReady())) return unavailable();
  if (req.headers.has("authorization")) return Response.json({ error: "Not allowed" }, { status: 401 });
  if (!strictSameOrigin(req)) return Response.json({ error: "Bad origin" }, { status: 403 });
  const key = `signup-ip:${clientIp(req)}`;
  if (!allowed(key, 20)) return tooMany();
  hit(key, WINDOW);
  const body = (await req.json().catch(() => null)) as { invite?: unknown; email?: unknown; password?: unknown } | null;
  const result = await signup(body?.invite, body?.email, body?.password);
  if ("error" in result) {
    return Response.json({ error: MESSAGES[result.error] }, { status: result.error === "invite" ? 403 : 400 });
  }
  jar.set(ACCOUNT_COOKIE, await createSession(result.account.id), accountCookieOptions);
  jar.delete(sessionCookie.name, sessionCookie.options);
  return Response.json({ ok: true }, { status: 201, headers: CLEAR_CACHE });
};
