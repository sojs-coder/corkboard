import type { RequestHandler } from "./$types";
import { accountAccess } from "#lib/access";
import { listInvites, listTokens } from "#lib/accounts/service";

/** The signed-in account, its MCP credentials (never the secrets) and, for the owner, invites. */
export const GET: RequestHandler = async ({ request: req }) => {
  const access = await accountAccess(req, "read");
  if ("denied" in access) return access.denied;
  const { account } = access;
  return Response.json(
    {
      email: account.email,
      isOwner: account.isOwner,
      tokens: await listTokens(account.id),
      invites: account.isOwner ? await listInvites(account.id) : [],
    },
    { headers: { "Cache-Control": "no-store" } },
  );
};
