import type { RequestHandler } from "./$types";
import { accountAccess } from "#lib/access";
import { removeGoogleAccount } from "#lib/google/auth";

export const DELETE: RequestHandler = async ({ request: req, params }) => {
  const access = await accountAccess(req, "write");
  if ("denied" in access) return access.denied;
  return (await removeGoogleAccount(access.account.id, params.id)) ? new Response(null, { status: 204 }) : Response.json({ error: "Not found" }, { status: 404 });
};
