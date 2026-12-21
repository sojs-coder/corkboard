import type { RequestHandler } from "./$types";
import { accountAccess } from "#lib/access";
import { pinTask } from "#lib/accounts/todos";
import { afterTaskChange } from "#lib/accounts/taskHooks";
import { isId } from "#lib/validate";

const NO_STORE = { "Cache-Control": "no-store" };

/** Pins a task: { boardId, cardId?, todoId? }, or { boardId: null } to make it loose. A card means its tied to-do, made if needed. */
export const POST: RequestHandler = async ({ request: req, params }) => {
  const access = await accountAccess(req, "write");
  if ("denied" in access) return access.denied;
  const b = (await req.json().catch(() => null)) as { boardId?: unknown; cardId?: unknown; todoId?: unknown } | null;
  const ok = (v: unknown) => v === undefined || v === null || isId(v);
  if (!b || !ok(b.boardId) || !ok(b.cardId) || !ok(b.todoId)) return Response.json({ error: "Bad pin." }, { status: 400, headers: NO_STORE });
  const to = b.boardId ? { boardId: b.boardId as string, cardId: (b.cardId as string) || undefined, todoId: (b.todoId as string) || undefined } : null;
  const task = await pinTask(access.account.id, params.id, to);
  if (!task) return Response.json({ error: "Not found" }, { status: 404, headers: NO_STORE });
  await afterTaskChange(access.account.id, task, "updated");
  return Response.json(task, { headers: NO_STORE });
};
