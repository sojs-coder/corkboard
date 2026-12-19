import type { RequestHandler } from "./$types";
import { boardAccess } from "#lib/access";
import { isId } from "#lib/validate";

export const DELETE: RequestHandler = async ({ request: req, params }) => {
  const access = await boardAccess(req, "write");
  if (access.denied) return access.denied;
  const { id } = params;
  if (!isId(id)) return Response.json({ error: "Bad id" }, { status: 400 });
  await access.store.deleteLink(id);
  return new Response(null, { status: 204 });
};
