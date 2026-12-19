import type { RequestHandler } from "./$types";
import { accountAccess } from "#lib/access";
import { startTask } from "#lib/accounts/sessions";

const NO_STORE = { "Cache-Control": "no-store" };

/** Starts a Claude Code session on the task's GitHub issue through its board's routine. Returns the task. */
export const POST: RequestHandler = async ({ request: req, params }) => {
  const access = await accountAccess(req, "write");
  if ("denied" in access) return access.denied;
  const r = await startTask(access.account.id, params.id);
  if ("error" in r) return Response.json({ error: r.error }, { status: r.status, headers: NO_STORE });
  return Response.json(r, { headers: NO_STORE });
};
