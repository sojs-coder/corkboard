import type { RequestHandler } from "./$types";
import { accountAccess } from "#lib/access";
import { createColumn, listColumns, scopeAllowed } from "#lib/accounts/sheets";
import { cleanColumnInput, MAX_COLUMNS } from "#lib/sheets";

const NO_STORE = { "Cache-Control": "no-store" };
const bad = (error: string, status = 400) => Response.json({ error }, { status, headers: NO_STORE });

/** ?scope=board:<id> | tasks | people */
export const GET: RequestHandler = async ({ request: req, url }) => {
  const access = await accountAccess(req, "read");
  if ("denied" in access) return access.denied;
  const scope = await scopeAllowed(access.account.id, url.searchParams.get("scope") ?? "");
  if (!scope) return bad("Not found", 404);
  return Response.json({ columns: await listColumns(access.account.id, scope) }, { headers: NO_STORE });
};

export const POST: RequestHandler = async ({ request: req }) => {
  const access = await accountAccess(req, "write");
  if ("denied" in access) return access.denied;
  const body = (await req.json().catch(() => null)) as { scope?: unknown } | null;
  const scope = await scopeAllowed(access.account.id, typeof body?.scope === "string" ? body.scope : "");
  if (!scope) return bad("Not found", 404);
  const input = cleanColumnInput(body);
  if (!input) return bad("Give the column a name and a type.");
  if ((await listColumns(access.account.id, scope)).length >= MAX_COLUMNS) return bad(`A sheet has at most ${MAX_COLUMNS} columns.`);
  return Response.json(await createColumn(access.account.id, scope, input), { status: 201, headers: NO_STORE });
};
