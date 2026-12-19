import type { RequestHandler } from "./$types";
import { accountAccess, boardStoreFor } from "#lib/access";
import { boardTargets, syncBoard } from "#lib/accounts/github";
import { isId } from "#lib/validate";

const NO_STORE = { "Cache-Control": "no-store" };
const fail = (status: number, error: string) => Response.json({ error }, { status, headers: NO_STORE });

/** Any member: pulls the board's GitHub repos and orgs onto it, with their own GitHub token. */
export const POST: RequestHandler = async ({ request: req, params }) => {
  const access = await accountAccess(req, "write");
  if ("denied" in access) return access.denied;
  const { id } = params;
  const found = isId(id) ? await boardStoreFor(access.account.id, id) : null;
  if (!found) return fail(404, "Not found");
  const targets = await boardTargets(id);
  if (!targets.length) return fail(400, "This board isn't linked to any GitHub repos yet. Add them under Share.");
  const r = await syncBoard(access.account.id, found.store, targets, id);
  if (r === "no-token") return fail(400, "Add a GitHub token on your Account page first.");
  if (r === "bad-token") return fail(400, "GitHub refused your token. Replace it on your Account page.");
  return Response.json(r, { headers: NO_STORE });
};
