import type { RequestHandler } from "./$types";
import { ACCOUNT_COOKIE, accountCookieOptions, CLEAR_CACHE, strictSameOrigin, unavailable } from "#lib/access";
import { accountsConfig } from "#lib/accounts/config";
import { accountsReady } from "#lib/accounts/db";
import { redeemLoginCode, sendLoginCode } from "#lib/accounts/loginCodes";
import { createSession } from "#lib/accounts/service";
import { sessionCookie } from "#lib/auth";
import { allowed, clientIp, hit, tooMany } from "#lib/ratelimit";

const WINDOW = 15 * 60 * 1000;
const NO_STORE = { "Cache-Control": "no-store" };

/**
 * { email } emails a one-time code; { email, code } signs in with it.
 * Asking for a code gets the same reply whether or not the account exists.
 */
export const POST: RequestHandler = async ({ request: req, cookies: jar }) => {
  const cfg = accountsConfig();
  if (cfg.mode === "off") return Response.json({ error: "Not found" }, { status: 404 });
  if (cfg.mode !== "on" || !(await accountsReady())) return unavailable();
  if (req.headers.has("authorization")) return Response.json({ error: "Not allowed" }, { status: 401 });
  if (!strictSameOrigin(req)) return Response.json({ error: "Bad origin" }, { status: 403 });
  const body = (await req.json().catch(() => null)) as { email?: unknown; code?: unknown } | null;
  const asking = body?.code === undefined;
  const key = `${asking ? "code-send" : "code-try"}-ip:${clientIp(req)}`;
  if (!allowed(key, asking ? 20 : 50)) return tooMany();
  hit(key, WINDOW);

  if (asking) {
    void sendLoginCode(body?.email).catch((err) => {
      console.error(`accounts: couldn't email a sign-in code (${(err as { status?: number }).status ?? (err as Error).name})`);
    });
    return Response.json({ ok: true }, { status: 202, headers: NO_STORE });
  }
  const account = await redeemLoginCode(body?.email, body?.code);
  if (!account) return Response.json({ error: "Wrong or expired code" }, { status: 401, headers: NO_STORE });
  jar.set(ACCOUNT_COOKIE, await createSession(account.id), accountCookieOptions);
  jar.delete(sessionCookie.name, sessionCookie.options);
  return Response.json({ ok: true }, { headers: CLEAR_CACHE });
};
