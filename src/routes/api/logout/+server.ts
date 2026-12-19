import type { RequestHandler } from "./$types";
import type { Cookies } from "@sveltejs/kit";
import { ACCOUNT_COOKIE, accountAccess, accountCookieOptions, CLEAR_CACHE } from "#lib/access";
import { accountsConfig } from "#lib/accounts/config";
import { revokeAllSessions, revokeSession } from "#lib/accounts/service";
import { sameOrigin, sessionCookie } from "#lib/auth";

export const POST: RequestHandler = async ({ request: req, cookies: jar }) => {
  if (accountsConfig().mode !== "off") return accountLogout(req, jar);
  if (!sameOrigin(req)) return Response.json({ error: "Bad origin" }, { status: 403 });
  jar.delete(sessionCookie.name, sessionCookie.options);
  return Response.json({ ok: true });
};

/** Revokes this session on the server (or every session, with { everywhere: true }). */
async function accountLogout(req: Request, jar: Cookies) {
  const access = await accountAccess(req, "write");
  if ("denied" in access) {
    // Not signed in (or not ready): still clear the cookies, change nothing else.
    if (access.denied.status === 401) {
      jar.delete(ACCOUNT_COOKIE, accountCookieOptions);
      jar.delete(sessionCookie.name, sessionCookie.options);
      return Response.json({ error: "Not signed in" }, { status: 401, headers: CLEAR_CACHE });
    }
    return access.denied;
  }
  const body = (await req.json().catch(() => null)) as { everywhere?: unknown } | null;
  if (body?.everywhere === true) await revokeAllSessions(access.account.id);
  else await revokeSession(jar.get(ACCOUNT_COOKIE));
  jar.delete(ACCOUNT_COOKIE, accountCookieOptions);
  jar.delete(sessionCookie.name, sessionCookie.options);
  return Response.json({ ok: true }, { headers: CLEAR_CACHE });
}
