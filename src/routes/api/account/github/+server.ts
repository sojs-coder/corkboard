import type { RequestHandler } from "./$types";
import { accountAccess } from "#lib/access";
import { canStoreTokens, setGithubToken } from "#lib/accounts/github";

const NO_STORE = { "Cache-Control": "no-store" };
const fail = (status: number, error: string) => Response.json({ error }, { status, headers: NO_STORE });

/** Saves (or with an empty token, removes) this account's GitHub token. */
export const PUT: RequestHandler = async ({ request: req }) => {
  const access = await accountAccess(req, "write");
  if ("denied" in access) return access.denied;
  const body = (await req.json().catch(() => null)) as { token?: unknown } | null;
  const token = typeof body?.token === "string" ? body.token.trim() : "";
  if (token.length > 255 || /\s/.test(token)) return fail(400, "That doesn't look like a GitHub token.");
  if (token && !canStoreTokens()) return fail(503, "This server can't store GitHub tokens yet (SECRETS_KEY is not set).");
  const r = await setGithubToken(access.account.id, token || null);
  if (r === "invalid") return fail(400, "GitHub didn't accept that token.");
  return Response.json({ github: r }, { headers: NO_STORE });
};
