import type { RequestHandler } from "./$types";
import { accountAccess } from "#lib/access";
import { nav } from "#lib/accounts/sheets";

/** The sidebar: boards (with colors and string chains), open tasks, people. */
export const GET: RequestHandler = async ({ request: req }) => {
  const access = await accountAccess(req, "read");
  if ("denied" in access) return access.denied;
  return Response.json(await nav(access.account.id), { headers: { "Cache-Control": "no-store" } });
};
