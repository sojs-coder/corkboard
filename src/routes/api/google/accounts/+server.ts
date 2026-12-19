import type { RequestHandler } from "./$types";
import { accountAccess } from "#lib/access";
import { googleAccounts, googleConfigured } from "#lib/google/auth";

export const GET: RequestHandler = async ({ request: req }) => {
  const access = await accountAccess(req, "read");
  if ("denied" in access) return access.denied;
  return Response.json({ configured: googleConfigured(), accounts: await googleAccounts(access.account.id) }, { headers: { "Cache-Control": "no-store" } });
};
