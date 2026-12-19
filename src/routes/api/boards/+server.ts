import type { RequestHandler } from "./$types";
import { accountAccess } from "#lib/access";
import { cleanBoardName, createBoard, listBoards } from "#lib/accounts/boards";

const NO_STORE = { "Cache-Control": "no-store" };

/** The boards the signed-in account owns or has joined, oldest first. */
export const GET: RequestHandler = async ({ request: req }) => {
  const access = await accountAccess(req, "read");
  if ("denied" in access) return access.denied;
  return Response.json(await listBoards(access.account.id), { headers: NO_STORE });
};

/** A new board, owned by the signed-in account. */
export const POST: RequestHandler = async ({ request: req }) => {
  const access = await accountAccess(req, "write");
  if ("denied" in access) return access.denied;
  const body = (await req.json().catch(() => null)) as { name?: unknown } | null;
  const name = cleanBoardName(body?.name);
  if (!name) return Response.json({ error: "Give the board a name of 1 to 80 characters." }, { status: 400, headers: NO_STORE });
  const board = await createBoard(access.account.id, name);
  if (board === "limit") {
    return Response.json({ error: "You have too many boards. Delete one first." }, { status: 409, headers: NO_STORE });
  }
  return Response.json(board, { status: 201, headers: NO_STORE });
};
