import type { RequestHandler } from "./$types";
import { ACCOUNT_COOKIE, accountCookieOptions, CLEAR_CACHE, strictSameOrigin, unavailable } from "#lib/access";
import { accountsConfig } from "#lib/accounts/config";
import { accountsReady } from "#lib/accounts/db";
import { createSession, MIN_PASSWORD, signup } from "#lib/accounts/service";
import { sessionCookie } from "#lib/auth";
import { allowed, clientIp, hit, tooMany } from "#lib/ratelimit";

const WINDOW = 15 * 60 * 1000;

const MESSAGES = {
  email: "That email can't be used here.",
  password: `Choose a password of at least ${MIN_PASSWORD} characters.`,
};

/** Open sign-up: an email and a password make an account with one board. */
export const POST: RequestHandler = async ({ request: req, cookies: jar }) => {
  const cfg = accountsConfig();
  if (cfg.mode === "off") return Response.json({ error: "Not found" }, { status: 404 });
  if (cfg.mode !== "on" || !(await accountsReady())) return unavailable();
  if (req.headers.has("authorization")) return Response.json({ error: "Not allowed" }, { status: 401 });
  if (!strictSameOrigin(req)) return Response.json({ error: "Bad origin" }, { status: 403 });
  const key = `signup-ip:${clientIp(req)}`;
  if (!allowed(key, 20)) return tooMany();
  hit(key, WINDOW);
  const body = (await req.json().catch(() => null)) as { email?: unknown; password?: unknown } | null;
  const result = await signup(body?.email, body?.password);
  if ("error" in result) {
    return Response.json({ error: MESSAGES[result.error] }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }
  jar.set(ACCOUNT_COOKIE, await createSession(result.account.id), accountCookieOptions);
  jar.delete(sessionCookie.name, sessionCookie.options);
  return Response.json({ ok: true }, { status: 201, headers: CLEAR_CACHE });
};
