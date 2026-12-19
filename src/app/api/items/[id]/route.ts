import { guardWrite } from "@/lib/auth";
import { getStore } from "@/lib/store";
import { cleanPatch, isId } from "@/lib/validate";

export async function PATCH(req: Request, ctx: RouteContext<"/api/items/[id]">) {
  const denied = await guardWrite(req);
  if (denied) return denied;
  const { id } = await ctx.params;
  if (!isId(id)) return Response.json({ error: "Bad id" }, { status: 400 });
  const patch = cleanPatch(await req.json().catch(() => null));
  const item = await (await getStore()).patchItem(id, patch);
  if (!item) return Response.json({ error: "Not found" }, { status: 404 });
  return Response.json(item);
}

export async function DELETE(req: Request, ctx: RouteContext<"/api/items/[id]">) {
  const denied = await guardWrite(req);
  if (denied) return denied;
  const { id } = await ctx.params;
  if (!isId(id)) return Response.json({ error: "Bad id" }, { status: 400 });
  await (await getStore()).deleteItem(id);
  return new Response(null, { status: 204 });
}
