import type { RequestHandler } from "./$types";
import { accountAccess, boardStoreFor } from "#lib/access";
import { fileResponse } from "#lib/fileResponse";
import { isId } from "#lib/validate";

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * Accounts-mode downloads from the account's default board (see
 * /api/v2/boards/:board/files/:id for any board). A browser cache is shared
 * by everyone who signs in on that browser, so nothing here (files or
 * errors) is ever stored; the path is new, so no response cached from the
 * shared board can answer it.
 */
export const GET: RequestHandler = async ({ request: req, params, url }) => {
  const access = await accountAccess(req, "read");
  if ("denied" in access) {
    const headers = new Headers(access.denied.headers);
    headers.set("Cache-Control", "no-store");
    return new Response(access.denied.body, { status: access.denied.status, headers });
  }
  const { id } = params;
  if (!isId(id)) return Response.json({ error: "Bad id" }, { status: 400, headers: NO_STORE });
  const found = await boardStoreFor(access.account.id, null);
  const file = found ? await found.store.getFile(id) : null;
  if (!file) return Response.json({ error: "Not found" }, { status: 404, headers: NO_STORE });
  return fileResponse(file, "no-store", url.searchParams);
};
