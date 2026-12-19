import { boardAccess } from "@/lib/access";
import { isId } from "@/lib/validate";

export async function DELETE(req: Request, ctx: RouteContext<"/api/links/[id]">) {
  const access = await boardAccess(req, "write");
  if (access.denied) return access.denied;
  const { id } = await ctx.params;
  if (!isId(id)) return Response.json({ error: "Bad id" }, { status: 400 });
  await access.store.deleteLink(id);
  return new Response(null, { status: 204 });
}
