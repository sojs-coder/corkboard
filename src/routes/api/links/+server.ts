import type { RequestHandler } from "./$types";
import { boardAccess } from "#lib/access";
import { cleanNewLink } from "#lib/validate";

export const POST: RequestHandler = async ({ request: req }) => {
  const access = await boardAccess(req, "write");
  if (access.denied) return access.denied;
  const link = cleanNewLink(await req.json().catch(() => null));
  if (!link) return Response.json({ error: "Invalid string" }, { status: 400 });
  try {
    await access.store.putLink(link);
  } catch {
    return Response.json({ error: "Both ends must exist" }, { status: 400 });
  }
  return Response.json(link, { status: 201 });
};
