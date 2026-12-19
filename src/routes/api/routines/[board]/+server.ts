import type { RequestHandler } from "./$types";
import { accountAccess } from "#lib/access";
import { deleteRoutine, setRoutine } from "#lib/accounts/sessions";
import { isId } from "#lib/validate";

const NO_STORE = { "Cache-Control": "no-store" };
const fail = (status: number, error: string) => Response.json({ error }, { status, headers: NO_STORE });

/** Board members: sets the board's routine {repo, fireUrl, token?}. A blank token keeps the stored one. */
export const PUT: RequestHandler = async ({ request: req, params }) => {
  const access = await accountAccess(req, "write");
  if ("denied" in access) return access.denied;
  if (!isId(params.board)) return fail(404, "Not found");
  const r = await setRoutine(access.account.id, params.board, await req.json().catch(() => null));
  if (r === "not-found") return fail(404, "Not found");
  if (r === "no-secrets") return fail(503, "This server can't store tokens (SECRETS_KEY isn't set).");
  if (r !== "ok") return fail(400, r.error);
  return new Response(null, { status: 204 });
};

export const DELETE: RequestHandler = async ({ request: req, params }) => {
  const access = await accountAccess(req, "write");
  if ("denied" in access) return access.denied;
  if (!isId(params.board)) return fail(404, "Not found");
  return (await deleteRoutine(access.account.id, params.board)) ? new Response(null, { status: 204 }) : fail(404, "Not found");
};
