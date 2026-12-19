import type { RequestHandler } from "./$types";
import { accountAccess } from "#lib/access";
import { boardRole, createShareCode } from "#lib/accounts/boards";
import { isId } from "#lib/validate";

const NO_STORE = { "Cache-Control": "no-store" };
const DEFAULT_HOURS = 168;
const MAX_HOURS = 720;
const notFound = () => Response.json({ error: "Not found" }, { status: 404, headers: NO_STORE });

/** Owner only: a share code for the board. The code is in this response only. */
export const POST: RequestHandler = async ({ request: req, params }) => {
  const access = await accountAccess(req, "write");
  if ("denied" in access) return access.denied;
  const me = access.account.id;
  const { id } = params;
  if (!isId(id)) return notFound();
  const role = await boardRole(me, id);
  if (!role) return notFound();
  const forbidden = () => Response.json({ error: "Only the board's owner can make share codes." }, { status: 403, headers: NO_STORE });
  if (role !== "owner") return forbidden();
  const body = (await req.json().catch(() => null)) as { hours?: unknown } | null;
  const hours = body?.hours === undefined ? DEFAULT_HOURS : body.hours;
  if (typeof hours !== "number" || !Number.isInteger(hours) || hours < 1 || hours > MAX_HOURS) {
    return Response.json({ error: `Codes last 1 to ${MAX_HOURS} hours.` }, { status: 400, headers: NO_STORE });
  }
  const made = await createShareCode(me, id, hours);
  if (made === "forbidden") return forbidden();
  if (made === "limit") {
    return Response.json({ error: "This board has too many live codes. Revoke one first." }, { status: 409, headers: NO_STORE });
  }
  return Response.json({ code: made.code, info: made.info }, { status: 201, headers: NO_STORE });
};
