import type { RequestHandler } from "./$types";
import { accountAccess } from "#lib/access";
import { listSessions, refreshSessions } from "#lib/accounts/sessions";
import { allowed, hit } from "#lib/ratelimit";

/** Re-reads GitHub for the newest sessions' tasks, then returns the sessions. */
export const POST: RequestHandler = async ({ request: req }) => {
  const access = await accountAccess(req, "write");
  if ("denied" in access) return access.denied;
  const key = `sessions-refresh:${access.account.id}`;
  if (!allowed(key, 6)) return Response.json({ error: "Refreshed a lot just now. Try again in a minute." }, { status: 429 });
  hit(key, 60_000);
  await refreshSessions(access.account.id);
  return Response.json({ sessions: await listSessions(access.account.id) }, { headers: { "Cache-Control": "no-store" } });
};
