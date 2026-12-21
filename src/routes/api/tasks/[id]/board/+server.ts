import type { RequestHandler } from "./$types";
import { accountAccess } from "#lib/access";
import { openTaskBoard } from "#lib/accounts/taskBoards";

/** Opens the task's own board, making it the first time. Returns { boardId }. */
export const POST: RequestHandler = async ({ request: req, params }) => {
  const access = await accountAccess(req, "write");
  if ("denied" in access) return access.denied;
  const boardId = await openTaskBoard(access.account.id, params.id);
  if (!boardId) return Response.json({ error: "Not found" }, { status: 404 });
  return Response.json({ boardId }, { headers: { "Cache-Control": "no-store" } });
};
