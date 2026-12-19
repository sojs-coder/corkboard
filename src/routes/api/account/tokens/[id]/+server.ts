import type { RequestHandler } from "./$types";
import { accountAccess } from "#lib/access";
import { revokeToken } from "#lib/accounts/service";

/** Revokes one of the signed-in account's credentials. Another account's id is simply not found. */
export const DELETE: RequestHandler = async ({ request: req, params }) => {
  const access = await accountAccess(req, "write");
  if ("denied" in access) return access.denied;
  const { id } = params;
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id) || !(await revokeToken(access.account.id, id))) {
    return Response.json({ error: "Not found" }, { status: 404 });
  }
  return new Response(null, { status: 204 });
};
