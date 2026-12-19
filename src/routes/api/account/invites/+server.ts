import type { RequestHandler } from "./$types";
import { accountAccess } from "#lib/access";
import { createInvite, INVITE_DEFAULT_HOURS, INVITE_MAX_HOURS, MAX_OPEN_INVITES } from "#lib/accounts/service";

/**
 * Owner only: a one-use invite. The secret is in this response only; the
 * link puts it after "#", so it never reaches server logs or Referer.
 */
export const POST: RequestHandler = async ({ request: req }) => {
  const access = await accountAccess(req, "write");
  if ("denied" in access) return access.denied;
  const body = (await req.json().catch(() => null)) as { hours?: unknown } | null;
  const hours = body?.hours === undefined ? INVITE_DEFAULT_HOURS : body.hours;
  if (typeof hours !== "number" || !Number.isInteger(hours) || hours < 1 || hours > INVITE_MAX_HOURS) {
    return Response.json({ error: `Invites last 1 to ${INVITE_MAX_HOURS} hours.` }, { status: 400 });
  }
  const made = await createInvite(access.account.id, hours);
  if (made === "forbidden") return Response.json({ error: "Only the owner can invite." }, { status: 403 });
  if (made === "limit") {
    return Response.json({ error: `At most ${MAX_OPEN_INVITES} open invites. Revoke one first.` }, { status: 409 });
  }
  return Response.json(
    { ...made.info, token: made.token, path: `/signup#invite=${made.token}` },
    { status: 201, headers: { "Cache-Control": "no-store" } },
  );
};
