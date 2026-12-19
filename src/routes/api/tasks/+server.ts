import type { RequestHandler } from "./$types";
import { accountAccess } from "#lib/access";
import { cleanTaskInput, createTask, listColumns, listTasks } from "#lib/accounts/sheets";
import { afterTaskChange } from "#lib/accounts/taskHooks";

const NO_STORE = { "Cache-Control": "no-store" };

/** Every task the account can see (its boards' and its own loose ones), plus the Tasks sheet's columns. ?board= narrows to one board. */
export const GET: RequestHandler = async ({ request: req, url }) => {
  const access = await accountAccess(req, "read");
  if ("denied" in access) return access.denied;
  const boardId = url.searchParams.get("board") ?? undefined;
  const [tasks, columns] = await Promise.all([listTasks(access.account.id, { boardId }), listColumns(access.account.id, "tasks")]);
  return Response.json({ tasks, columns }, { headers: NO_STORE });
};

export const POST: RequestHandler = async ({ request: req }) => {
  const access = await accountAccess(req, "write");
  if ("denied" in access) return access.denied;
  const input = cleanTaskInput(await req.json().catch(() => null), true);
  if (!input?.title) return Response.json({ error: "A task needs a title." }, { status: 400, headers: NO_STORE });
  const task = await createTask(access.account.id, { ...input, title: input.title, src: "you" });
  if (!task) return Response.json({ error: "Not found" }, { status: 404, headers: NO_STORE });
  await afterTaskChange(access.account.id, task, "created");
  return Response.json(task, { status: 201, headers: NO_STORE });
};
