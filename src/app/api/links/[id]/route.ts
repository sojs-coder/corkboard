import { guardWrite } from "@/lib/auth";
import { getStore } from "@/lib/store";
import { isId } from "@/lib/validate";

export async function DELETE(req: Request, ctx: RouteContext<"/api/links/[id]">) {
  const denied = await guardWrite(req);
  if (denied) return denied;
  const { id } = await ctx.params;
  if (!isId(id)) return Response.json({ error: "Bad id" }, { status: 400 });
  await (await getStore()).deleteLink(id);
  return new Response(null, { status: 204 });
}
