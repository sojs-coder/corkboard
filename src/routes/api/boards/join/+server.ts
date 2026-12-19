import type { RequestHandler } from "./$types";
import { accountAccess } from "#lib/access";
import { joinWithCode } from "#lib/accounts/boards";
import { allowed, clientIp, hit, tooMany } from "#lib/ratelimit";

const NO_STORE = { "Cache-Control": "no-store" };
const WINDOW = 15 * 60 * 1000;
const MAX_FAILURES = 10;

/** Joins a board with a share code. Only wrong codes count against the rate limit. */
export const POST: RequestHandler = async ({ request: req }) => {
  const access = await accountAccess(req, "write");
  if ("denied" in access) return access.denied;
  const keys = [`join-acct:${access.account.id}`, `join-ip:${clientIp(req)}`];
  if (!keys.every((k) => allowed(k, MAX_FAILURES))) return tooMany();
  const body = (await req.json().catch(() => null)) as { code?: unknown } | null;
  const joined = await joinWithCode(access.account.id, body?.code);
  if (joined === "invalid") {
    for (const k of keys) hit(k, WINDOW);
    return Response.json({ error: "That code isn't valid." }, { status: 400, headers: NO_STORE });
  }
  return Response.json({ boardId: joined.boardId }, { headers: NO_STORE });
};
