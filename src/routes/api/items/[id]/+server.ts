import type { RequestHandler } from "./$types";
import { boardAccess } from "#lib/access";
import { cleanPatch, isId } from "#lib/validate";

export const PATCH: RequestHandler = async ({ request: req, params }) => {
  const access = await boardAccess(req, "write");
  if (access.denied) return access.denied;
  const { id } = params;
  if (!isId(id)) return Response.json({ error: "Bad id" }, { status: 400 });
  const patch = cleanPatch(await req.json().catch(() => null));
  const item = await access.store.patchItem(id, patch);
  if (!item) return Response.json({ error: "Not found" }, { status: 404 });
  return Response.json(item);
};

export const DELETE: RequestHandler = async ({ request: req, params }) => {
  const access = await boardAccess(req, "write");
  if (access.denied) return access.denied;
  const { id } = params;
  if (!isId(id)) return Response.json({ error: "Bad id" }, { status: 400 });
  await access.store.deleteItem(id);
  return new Response(null, { status: 204 });
};
