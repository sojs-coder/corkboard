import type { RequestHandler } from "./$types";
import { boardAccess } from "#lib/access";
import { cleanNewItem } from "#lib/validate";

export const POST: RequestHandler = async ({ request: req }) => {
  const access = await boardAccess(req, "write");
  if (access.denied) return access.denied;
  const item = cleanNewItem(await req.json().catch(() => null));
  if (!item) return Response.json({ error: "Invalid item" }, { status: 400 });
  await access.store.putItem(item);
  return Response.json(item, { status: 201 });
};
