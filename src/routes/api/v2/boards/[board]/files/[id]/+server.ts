import type { RequestHandler } from "./$types";
import { accountAccess, boardStoreFor } from "#lib/access";
import { fileResponse } from "#lib/fileResponse";
import { isId } from "#lib/validate";

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * Downloads from one board, for its members only. Like /api/v2/files/:id,
 * nothing here (files or errors) is ever stored in the browser cache.
 */
export const GET: RequestHandler = async ({ request: req, params, url }) => {
  const access = await accountAccess(req, "read");
  if ("denied" in access) {
    const headers = new Headers(access.denied.headers);
    headers.set("Cache-Control", "no-store");
    return new Response(access.denied.body, { status: access.denied.status, headers });
  }
  const { board, id } = params;
  if (!isId(board) || !isId(id)) return Response.json({ error: "Bad id" }, { status: 400, headers: NO_STORE });
  const found = await boardStoreFor(access.account.id, board);
  const file = found ? await found.store.getFile(id) : null;
  if (!file) return Response.json({ error: "Not found" }, { status: 404, headers: NO_STORE });
  return fileResponse(file, "no-store", url.searchParams);
};
