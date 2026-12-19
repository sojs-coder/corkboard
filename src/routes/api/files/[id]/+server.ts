import type { RequestHandler } from "./$types";
import { boardAccess } from "#lib/access";
import { accountsConfig } from "#lib/accounts/config";
import { storedFileResponse } from "#lib/storedFileResponse";
import { isId } from "#lib/validate";

/**
 * Downloads for the shared board (accounts mode off). Its responses may be
 * cached privately for a year at this URL, so in accounts mode this path is
 * refused outright; account files live at /api/v2/files/:id, never cached.
 */
export const GET: RequestHandler = async ({ request: req, params, url }) => {
  if (accountsConfig().mode !== "off") {
    return Response.json({ error: "Not found" }, { status: 404, headers: { "Cache-Control": "no-store" } });
  }
  const access = await boardAccess(req, "read");
  if (access.denied) return access.denied;
  const { id } = params;
  if (!isId(id)) return Response.json({ error: "Bad id" }, { status: 400 });
  return storedFileResponse(access.store, id, "private, max-age=31536000, immutable", url.searchParams);
};
