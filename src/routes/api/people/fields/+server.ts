import type { RequestHandler } from "./$types";
import { accountAccess } from "#lib/access";
import { peopleFields, setPersonFields } from "#lib/accounts/sheets";
import { cleanFields } from "#lib/sheets";

const NO_STORE = { "Cache-Control": "no-store" };

/** Custom People-sheet values for everyone, keyed by person (contactKey of the name). */
export const GET: RequestHandler = async ({ request: req }) => {
  const access = await accountAccess(req, "read");
  if ("denied" in access) return access.denied;
  return Response.json({ fields: await peopleFields(access.account.id) }, { headers: NO_STORE });
};

/** { name, fields }: merges into that person's values (null clears one). */
export const PUT: RequestHandler = async ({ request: req }) => {
  const access = await accountAccess(req, "write");
  if ("denied" in access) return access.denied;
  const body = (await req.json().catch(() => null)) as { name?: unknown; fields?: unknown } | null;
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  const fields = cleanFields(body?.fields);
  if (!name || name.length > 160 || !fields) return Response.json({ error: "Give a name and fields." }, { status: 400, headers: NO_STORE });
  return Response.json({ fields: await setPersonFields(access.account.id, name, fields) }, { headers: NO_STORE });
};
