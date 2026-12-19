import type { RequestHandler } from "./$types";
import { accountAccess } from "#lib/access";
import { GoogleError } from "#lib/google/auth";
import { isGid, modifyThread, thread } from "#lib/google/gmail";

const NO_STORE = { "Cache-Control": "no-store" };
const fail = (status: number, error: string) => Response.json({ error }, { status, headers: NO_STORE });
const googleFail = (e: unknown) => (e instanceof GoogleError ? fail(e.status === 404 ? 404 : 502, e.message) : Promise.reject(e));

/** One thread, full messages. ?account=<google account id>&id=<thread id> */
export const GET: RequestHandler = async ({ request: req, url }) => {
  const access = await accountAccess(req, "read");
  if ("denied" in access) return access.denied;
  const gid = url.searchParams.get("account"), id = url.searchParams.get("id");
  if (!isGid(gid) || !isGid(id)) return fail(400, "Bad thread.");
  try {
    return Response.json(await thread(access.account.id, gid, id), { headers: NO_STORE });
  } catch (e) {
    return googleFail(e);
  }
};

const ACTIONS = {
  read: { remove: ["UNREAD"] },
  unread: { add: ["UNREAD"] },
  archive: { remove: ["INBOX"] },
} as const;

/** { account, id, action: "read" | "unread" | "archive" } */
export const POST: RequestHandler = async ({ request: req }) => {
  const access = await accountAccess(req, "write");
  if ("denied" in access) return access.denied;
  const b = (await req.json().catch(() => null)) as { account?: unknown; id?: unknown; action?: unknown } | null;
  const action = typeof b?.action === "string" && Object.hasOwn(ACTIONS, b.action) ? ACTIONS[b.action as keyof typeof ACTIONS] : null;
  if (!b || !isGid(b.account) || !isGid(b.id) || !action) return fail(400, "Bad request.");
  try {
    await modifyThread(access.account.id, b.account, b.id, { add: [...("add" in action ? action.add : [])], remove: [...("remove" in action ? action.remove : [])] });
    return new Response(null, { status: 204, headers: NO_STORE });
  } catch (e) {
    return googleFail(e);
  }
};
