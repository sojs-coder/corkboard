import { isNativeDataConflict, nativeDataConflictResponse } from "#lib/accounts/table-conflict";
import type { RequestHandler } from "./$types";
import { accountAccess } from "#lib/access";
import { boardRole, cleanBoardName, deleteBoard, leaveBoard, listBoards, renameBoard } from "#lib/accounts/boards";
import { cleanTargets, setBoardTargets } from "#lib/accounts/github";
import { setBoardColor } from "#lib/accounts/sheets";
import { isId } from "#lib/validate";

const NO_STORE = { "Cache-Control": "no-store" };
const notFound = () => Response.json({ error: "Not found" }, { status: 404, headers: NO_STORE });

/** Owner only: renames the board and/or sets the GitHub repos and orgs it syncs. */
export const PATCH: RequestHandler = async ({ request: req, params }) => {
  const access = await accountAccess(req, "write");
  if ("denied" in access) return access.denied;
  const me = access.account.id;
  const { id } = params;
  if (!isId(id)) return notFound();
  const role = await boardRole(me, id);
  if (!role) return notFound();
  const body = (await req.json().catch(() => null)) as { name?: unknown; github?: unknown; color?: unknown } | null;
  // Any member may recolor the board in the sidebar; everything else is the owner's.
  if (typeof body?.color === "string" && !(await setBoardColor(me, id, body.color)))
    return Response.json({ error: "Pick a color like #ff825c." }, { status: 400, headers: NO_STORE });
  if (body?.name === undefined && body?.github === undefined) {
    const b = (await listBoards(me)).find((x) => x.id === id);
    return b ? Response.json(b, { headers: NO_STORE }) : notFound();
  }
  if (role !== "owner") return Response.json({ error: "Only the board's owner can change it." }, { status: 403, headers: NO_STORE });
  if (body?.github !== undefined) {
    const targets = cleanTargets(body.github);
    if (!targets)
      return Response.json({ error: "List up to 20 GitHub repos (owner/repo) or orgs, one per line." }, { status: 400, headers: NO_STORE });
    if (!(await setBoardTargets(me, id, targets))) return notFound();
  }
  if (body?.name !== undefined) {
    const name = cleanBoardName(body.name);
    if (!name) return Response.json({ error: "Give the board a name of 1 to 80 characters." }, { status: 400, headers: NO_STORE });
    if (!(await renameBoard(me, id, name))) return notFound();
  }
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
  try {
    const done = role === "owner" ? await deleteBoard(me, id) : await leaveBoard(me, id);
    return done ? new Response(null, { status: 204 }) : notFound();
  } catch (e) { if (isNativeDataConflict(e)) return nativeDataConflictResponse(); throw e; }
};
