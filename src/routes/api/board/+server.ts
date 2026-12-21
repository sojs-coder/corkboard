import type { RequestHandler } from "./$types";
import { boardAccess } from "#lib/access";
import { liftBoardTodos } from "#lib/accounts/todos";

export const GET: RequestHandler = async ({ request: req }) => {
  const access = await boardAccess(req, "read");
  if (access.denied) return access.denied;
  let board = await access.store.getBoard();
  if (access.account && access.boardId && (await liftBoardTodos(access.account.id, access.boardId, board.items))) board = await access.store.getBoard();
  return Response.json(board, { headers: { "Cache-Control": "no-store" } });
};
