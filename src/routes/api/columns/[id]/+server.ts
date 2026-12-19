import type { RequestHandler } from "./$types";
import { accountAccess } from "#lib/access";
import { deleteColumn, updateColumn } from "#lib/accounts/sheets";

const NO_STORE = { "Cache-Control": "no-store" };
const notFound = () => Response.json({ error: "Not found" }, { status: 404, headers: NO_STORE });

/** Rename, change choices, or move a column. Its type is fixed once made. */
export const PATCH: RequestHandler = async ({ request: req, params }) => {
  const access = await accountAccess(req, "write");
  if ("denied" in access) return access.denied;
  const o = ((await req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  const name = typeof o.name === "string" && o.name.trim() ? o.name.trim().slice(0, 60) : undefined;
  const options = Array.isArray(o.options) ? o.options.filter((x): x is string => typeof x === "string").map((x) => x.trim().slice(0, 60)).filter(Boolean).slice(0, 50) : undefined;
  const position = typeof o.position === "number" && Number.isFinite(o.position) ? o.position : undefined;
  const col = await updateColumn(access.account.id, params.id, { name, options, position });
  return col ? Response.json(col, { headers: NO_STORE }) : notFound();
};

export const DELETE: RequestHandler = async ({ request: req, params }) => {
  const access = await accountAccess(req, "write");
  if ("denied" in access) return access.denied;
  return (await deleteColumn(access.account.id, params.id)) ? new Response(null, { status: 204 }) : notFound();
};
