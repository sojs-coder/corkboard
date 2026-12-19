import { accountAccess } from "@/lib/access";
import { revokeInvite } from "@/lib/accounts/service";

/** Owner only: withdraws an unused invite. */
export async function DELETE(req: Request, ctx: RouteContext<"/api/account/invites/[id]">) {
  const access = await accountAccess(req, "write");
  if ("denied" in access) return access.denied;
  if (!access.account.isOwner) return Response.json({ error: "Only the owner can manage invites." }, { status: 403 });
  const { id } = await ctx.params;
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id) || !(await revokeInvite(access.account.id, id))) {
    return Response.json({ error: "Not found" }, { status: 404 });
  }
  return new Response(null, { status: 204 });
}
