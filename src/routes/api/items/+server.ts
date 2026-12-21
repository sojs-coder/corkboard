import type { RequestHandler } from "./$types";
import { boardAccess } from "#lib/access";
import { cleanNewItem } from "#lib/validate";
import { liftTodo } from "#lib/accounts/todos";

export const POST: RequestHandler = async ({ request: req }) => {
  const access = await boardAccess(req, "write");
  if (access.denied) return access.denied;
  const item = cleanNewItem(await req.json().catch(() => null));
  if (!item) return Response.json({ error: "Invalid item" }, { status: 400 });
  await access.store.putItem(item);
  // A to-do's lines become its tasks.
  const saved = access.account && access.boardId ? await liftTodo(access.account.id, access.boardId, item) : item;
  return Response.json(saved, { status: 201 });
};
