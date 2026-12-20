import type { RequestHandler } from "./$types";
import { accountAccess } from "#lib/access";
import { mergeDuplicates } from "#lib/accounts/contacts";

/** Merges same-name contact cards on each of the account's boards. */
export const POST: RequestHandler = async ({ request: req }) => {
  const access = await accountAccess(req, "write");
  if ("denied" in access) return access.denied;
  return Response.json({ removed: await mergeDuplicates(access.account.id) }, { headers: { "Cache-Control": "no-store" } });
};
