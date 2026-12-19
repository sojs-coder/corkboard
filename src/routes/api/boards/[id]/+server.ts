import type { RequestHandler } from "./$types";
import { accountAccess } from "#lib/access";
import { boardRole, cleanBoardName, deleteBoard, leaveBoard, listBoards, renameBoard } from "#lib/accounts/boards";
import { isId } from "#lib/validate";

const NO_STORE = { "Cache-Control": "no-store" };
const notFound = () => Response.json({ error: "Not found" }, { status: 404, headers: NO_STORE });

/** Owner only: renames the board. */
export const PATCH: RequestHandler = async ({ request: req, params }) => {
  const access = await accountAccess(req, "write");
  if ("denied" in access) return access.denied;
  const me = access.account.id;
  const { id } = params;
  if (!isId(id)) return notFound();
  const role = await boardRole(me, id);
  if (!role) return notFound();
  if (role !== "owner") return Response.json({ error: "Only the board's owner can rename it." }, { status: 403, headers: NO_STORE });
  const body = (await req.json().catch(() => null)) as { name?: unknown } | null;
  const name = cleanBoardName(body?.name);
  if (!name) return Response.json({ error: "Give the board a name of 1 to 80 characters." }, { status: 400, headers: NO_STORE });
  if (!(await renameBoard(me, id, name))) return notFound();
  const board = (await listBoards(me)).find((b) => b.id === id);
  return board ? Response.json(board, { headers: NO_STORE }) : notFound();
};

/** The owner deletes the board and everything on it; an editor leaves it. */
export const DELETE: RequestHandler = async ({ request: req, params }) => {
  const access = await accountAccess(req, "write");
  if ("denied" in access) return access.denied;
  const me = access.account.id;
  const { id } = params;
  if (!isId(id)) return notFound();
  const role = await boardRole(me, id);
  if (!role) return notFound();
  const done = role === "owner" ? await deleteBoard(me, id) : await leaveBoard(me, id);
  return done ? new Response(null, { status: 204 }) : notFound();
};
