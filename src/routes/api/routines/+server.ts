import type { RequestHandler } from "./$types";
import { accountAccess } from "#lib/access";
import { listRoutines } from "#lib/accounts/sessions";

/** Each of the account's boards with its routine (repo and fire URL; never the token). */
export const GET: RequestHandler = async ({ request: req }) => {
  const access = await accountAccess(req, "read");
  if ("denied" in access) return access.denied;
  return Response.json({ routines: await listRoutines(access.account.id) }, { headers: { "Cache-Control": "no-store" } });
};
