import type { RequestHandler } from "./$types";
import { accountAccess } from "#lib/access";
import { listBoards, listMembers, listShareCodes } from "#lib/accounts/boards";
import { isId } from "#lib/validate";

const NO_STORE = { "Cache-Control": "no-store" };

/** Any member: the board, its members and (owner only) its live share codes. */
export const GET: RequestHandler = async ({ request: req, params }) => {
  const access = await accountAccess(req, "read");
  if ("denied" in access) return access.denied;
  const me = access.account.id;
  const { id } = params;
  const board = isId(id) ? (await listBoards(me)).find((b) => b.id === id) : undefined;
  const members = board ? await listMembers(me, id) : null;
  if (!board || !members) return Response.json({ error: "Not found" }, { status: 404, headers: NO_STORE });
  const codes = board.role === "owner" ? ((await listShareCodes(me, id)) ?? []) : [];
  return Response.json({ board, members, codes }, { headers: NO_STORE });
};
