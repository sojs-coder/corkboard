import type { RequestHandler } from "./$types";
import type { Cookies } from "@sveltejs/kit";
import { ACCOUNT_COOKIE, accountCookieOptions, CLEAR_CACHE, strictSameOrigin, unavailable } from "#lib/access";
import { accountsConfig } from "#lib/accounts/config";
import { normalizeEmail } from "#lib/accounts/core.mjs";
import { accountsReady } from "#lib/accounts/db";
import { checkLogin, createSession } from "#lib/accounts/service";
import { authMode, checkPassword, makeSession, sameOrigin, sessionCookie } from "#lib/auth";
import { allowed, clear, clientIp, hit, tooMany } from "#lib/ratelimit";

let lastFail = 0;
const WINDOW = 15 * 60 * 1000;

export const POST: RequestHandler = async ({ request: req, cookies: jar }) => {
  if (accountsConfig().mode !== "off") return accountLogin(req, jar);
  if (!sameOrigin(req)) return Response.json({ error: "Bad origin" }, { status: 403 });
  if (authMode() !== "password") {
    return Response.json({ error: "No password is set on this server" }, { status: 400 });
  }
  const body = (await req.json().catch(() => null)) as { password?: unknown } | null;
  const attempt = typeof body?.password === "string" ? body.password : "";
  // Slow down guessing: at most one failed try per second.
  const wait = lastFail + 1000 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  if (!checkPassword(attempt)) {
    lastFail = Date.now();
    return Response.json({ error: "Wrong password" }, { status: 401 });
  }
  jar.set(sessionCookie.name, makeSession(), sessionCookie.options);
  return Response.json({ ok: true });
};

/** Email and password. Failures are counted per address and per client. */
async function accountLogin(req: Request, jar: Cookies) {
  if (accountsConfig().mode !== "on" || !(await accountsReady())) return unavailable();
  if (!strictSameOrigin(req)) return Response.json({ error: "Bad origin" }, { status: 403 });
  const body = (await req.json().catch(() => null)) as { email?: unknown; password?: unknown } | null;
  const email = normalizeEmail(body?.email) ?? "invalid";
  const keys = [`login-email:${email}`, `login-ip:${clientIp(req)}`];
  if (!allowed(keys[0], 10) || !allowed(keys[1], 50)) return tooMany();
  const account = await checkLogin(body?.email, body?.password);
  if (!account) {
    for (const k of keys) hit(k, WINDOW);
    return Response.json({ error: "Wrong email or password" }, { status: 401 });
  }
  clear(keys[0]);
  jar.set(ACCOUNT_COOKIE, await createSession(account.id), accountCookieOptions);
  // A password-era cookie is never honored here; drop it.
  jar.delete(sessionCookie.name, sessionCookie.options);
  return Response.json({ ok: true }, { headers: CLEAR_CACHE });
}
