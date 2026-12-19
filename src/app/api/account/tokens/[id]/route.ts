import { accountAccess } from "@/lib/access";
import { revokeToken } from "@/lib/accounts/service";

/** Revokes one of the signed-in account's credentials. Another account's id is simply not found. */
export async function DELETE(req: Request, ctx: RouteContext<"/api/account/tokens/[id]">) {
  const access = await accountAccess(req, "write");
  if ("denied" in access) return access.denied;
  const { id } = await ctx.params;
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id) || !(await revokeToken(access.account.id, id))) {
    return Response.json({ error: "Not found" }, { status: 404 });
  }
  return new Response(null, { status: 204 });
}
