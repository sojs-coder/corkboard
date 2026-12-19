import type { RequestHandler } from "./$types";
import { accountAccess } from "#lib/access";
import { boardRole, revokeShareCode } from "#lib/accounts/boards";
import { isId } from "#lib/validate";

const NO_STORE = { "Cache-Control": "no-store" };
const notFound = () => Response.json({ error: "Not found" }, { status: 404, headers: NO_STORE });

/** Owner only: revokes a share code. Members who already joined stay. */
export const DELETE: RequestHandler = async ({ request: req, params }) => {
  const access = await accountAccess(req, "write");
  if ("denied" in access) return access.denied;
  const me = access.account.id;
  const { id, codeId } = params;
  if (!isId(id) || !isId(codeId)) return notFound();
  const role = await boardRole(me, id);
  if (!role) return notFound();
  if (role !== "owner") return Response.json({ error: "Only the board's owner can revoke codes." }, { status: 403, headers: NO_STORE });
  return (await revokeShareCode(me, id, codeId)) ? new Response(null, { status: 204 }) : notFound();
};
