import type { RequestHandler } from "./$types";
import { accountAccess } from "#lib/access";
import { boardRole, removeMember } from "#lib/accounts/boards";
import { isId } from "#lib/validate";

const NO_STORE = { "Cache-Control": "no-store" };
const notFound = () => Response.json({ error: "Not found" }, { status: 404, headers: NO_STORE });

/** Owner only: removes another member from the board. To leave, use DELETE /api/boards/:id. */
export const DELETE: RequestHandler = async ({ request: req, params }) => {
  const access = await accountAccess(req, "write");
  if ("denied" in access) return access.denied;
  const me = access.account.id;
  const { id, accountId } = params;
  if (!isId(id) || !isId(accountId)) return notFound();
  const role = await boardRole(me, id);
  if (!role) return notFound();
  if (role !== "owner") return Response.json({ error: "Only the board's owner can remove members." }, { status: 403, headers: NO_STORE });
  if (accountId === me) return Response.json({ error: "You can't remove yourself. Delete the board instead." }, { status: 400, headers: NO_STORE });
  return (await removeMember(me, id, accountId)) ? new Response(null, { status: 204 }) : notFound();
};
