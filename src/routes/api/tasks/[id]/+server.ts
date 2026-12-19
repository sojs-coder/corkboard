import type { RequestHandler } from "./$types";
import { accountAccess } from "#lib/access";
import { cleanTaskInput, deleteTask, updateTask } from "#lib/accounts/sheets";
import { afterTaskChange } from "#lib/accounts/taskHooks";

const NO_STORE = { "Cache-Control": "no-store" };
const notFound = () => Response.json({ error: "Not found" }, { status: 404, headers: NO_STORE });

/** Changes some of a task's fields; `fields` merges (null clears one). */
export const PATCH: RequestHandler = async ({ request: req, params }) => {
  const access = await accountAccess(req, "write");
  if ("denied" in access) return access.denied;
  const input = cleanTaskInput(await req.json().catch(() => null), false);
  if (!input) return Response.json({ error: "Those changes aren't valid." }, { status: 400, headers: NO_STORE });
  const task = await updateTask(access.account.id, params.id, input);
  if (!task) return notFound();
  await afterTaskChange(access.account.id, task, "updated");
  return Response.json(task, { headers: NO_STORE });
};

export const DELETE: RequestHandler = async ({ request: req, params }) => {
  const access = await accountAccess(req, "write");
  if ("denied" in access) return access.denied;
  return (await deleteTask(access.account.id, params.id)) ? new Response(null, { status: 204 }) : notFound();
};
