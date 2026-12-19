import type { RequestHandler } from "./$types";
import { accountAccess } from "#lib/access";
import { syncGoogleTasks } from "#lib/google/tasks";

/** Pulls Google Tasks into corkboard now (it also runs every 5 minutes). */
export const POST: RequestHandler = async ({ request: req }) => {
  const access = await accountAccess(req, "write");
  if ("denied" in access) return access.denied;
  return Response.json(await syncGoogleTasks(access.account.id), { headers: { "Cache-Control": "no-store" } });
};
