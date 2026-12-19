import type { RequestHandler } from "./$types";
import { accountAccess } from "#lib/access";
import { listSessions } from "#lib/accounts/sessions";

/** Claude Code sessions on the account's boards, newest first, with their task's GitHub status. */
export const GET: RequestHandler = async ({ request: req }) => {
  const access = await accountAccess(req, "read");
  if ("denied" in access) return access.denied;
  return Response.json({ sessions: await listSessions(access.account.id) }, { headers: { "Cache-Control": "no-store" } });
};
