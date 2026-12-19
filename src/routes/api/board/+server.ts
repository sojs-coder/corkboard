import type { RequestHandler } from "./$types";
import { boardAccess } from "#lib/access";

export const GET: RequestHandler = async ({ request: req }) => {
  const access = await boardAccess(req, "read");
  if (access.denied) return access.denied;
  const board = await access.store.getBoard();
  return Response.json(board, { headers: { "Cache-Control": "no-store" } });
};
