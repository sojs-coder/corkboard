import type { RequestHandler } from "./$types";
import { accountAccess } from "#lib/access";
import { cleanName, createToken, MAX_TOKENS } from "#lib/accounts/service";

/** Creates a named MCP credential. The secret is in this response only. */
export const POST: RequestHandler = async ({ request: req }) => {
  const access = await accountAccess(req, "write");
  if ("denied" in access) return access.denied;
  const body = (await req.json().catch(() => null)) as { name?: unknown } | null;
  const name = cleanName(body?.name);
  if (!name) return Response.json({ error: "Give the credential a name of 1 to 60 characters." }, { status: 400 });
  const made = await createToken(access.account.id, name);
  if (made === "limit") {
    return Response.json({ error: `You can have at most ${MAX_TOKENS} credentials. Revoke one first.` }, { status: 409 });
  }
  return Response.json({ ...made.info, token: made.token }, { status: 201, headers: { "Cache-Control": "no-store" } });
};
