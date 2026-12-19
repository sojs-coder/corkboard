import { cookies } from "next/headers";
import { ACCOUNT_COOKIE, accountAccess, CLEAR_CACHE } from "@/lib/access";
import { accountsConfig } from "@/lib/accounts/config";
import { revokeAllSessions, revokeSession } from "@/lib/accounts/service";
import { sameOrigin, sessionCookie } from "@/lib/auth";

export async function POST(req: Request) {
  if (accountsConfig().mode !== "off") return accountLogout(req);
  if (!sameOrigin(req)) return Response.json({ error: "Bad origin" }, { status: 403 });
  const jar = await cookies();
  jar.delete(sessionCookie.name);
  return Response.json({ ok: true });
}

/** Revokes this session on the server (or every session, with { everywhere: true }). */
async function accountLogout(req: Request) {
  const access = await accountAccess(req, "write");
  const jar = await cookies();
  if ("denied" in access) {
    // Not signed in (or not ready): still clear the cookies, change nothing else.
    if (access.denied.status === 401) {
      jar.delete(ACCOUNT_COOKIE);
      jar.delete(sessionCookie.name);
      return Response.json({ error: "Not signed in" }, { status: 401, headers: CLEAR_CACHE });
    }
    return access.denied;
  }
  const body = (await req.json().catch(() => null)) as { everywhere?: unknown } | null;
  if (body?.everywhere === true) await revokeAllSessions(access.account.id);
  else await revokeSession(jar.get(ACCOUNT_COOKIE)?.value);
  jar.delete(ACCOUNT_COOKIE);
  jar.delete(sessionCookie.name);
  return Response.json({ ok: true }, { headers: CLEAR_CACHE });
}
