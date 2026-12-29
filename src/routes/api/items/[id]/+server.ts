import { isNativeDataConflict, nativeDataConflictResponse } from "#lib/accounts/table-conflict";
import type { RequestHandler } from "./$types";
import { boardAccess } from "#lib/access";
import { cleanPatch, isId } from "#lib/validate";
import { liftTodo } from "#lib/accounts/todos";

export const PATCH: RequestHandler = async ({ request: req, params }) => {
  const access = await boardAccess(req, "write");
  if (access.denied) return access.denied;
  const { id } = params;
  if (!isId(id)) return Response.json({ error: "Bad id" }, { status: 400 });
  const patch = cleanPatch(await req.json().catch(() => null));
  const item = await access.store.patchItem(id, patch);
  if (!item) return Response.json({ error: "Not found" }, { status: 404 });
  // New lines on a to-do become its tasks.
  return Response.json(access.account && access.boardId && patch.text !== undefined ? await liftTodo(access.account.id, access.boardId, item) : item);
};

export const DELETE: RequestHandler = async ({ request: req, params }) => {
  const access = await boardAccess(req, "write");
  if (access.denied) return access.denied;
  const { id } = params;
  if (!isId(id)) return Response.json({ error: "Bad id" }, { status: 400 });
  try { await access.store.deleteItem(id); } catch (e) { if (isNativeDataConflict(e)) return nativeDataConflictResponse(); throw e; }
  return new Response(null, { status: 204 });
};
