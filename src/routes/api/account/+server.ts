import type { RequestHandler } from "./$types";
import { accountAccess } from "#lib/access";
import { listTokens } from "#lib/accounts/service";

/** The signed-in account and its MCP credentials (never the secrets). */
export const GET: RequestHandler = async ({ request: req }) => {
  const access = await accountAccess(req, "read");
  if ("denied" in access) return access.denied;
  const { account } = access;
  return Response.json(
    { email: account.email, tokens: await listTokens(account.id) },
    { headers: { "Cache-Control": "no-store" } },
  );
};
