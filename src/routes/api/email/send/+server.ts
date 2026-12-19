import type { RequestHandler } from "./$types";
import { accountAccess } from "#lib/access";
import { GoogleError, googleAccounts } from "#lib/google/auth";
import { cleanRecipients, isGid, oneLine, send } from "#lib/google/gmail";

const NO_STORE = { "Cache-Control": "no-store" };
const fail = (status: number, error: string) => Response.json({ error }, { status, headers: NO_STORE });
const MAX_BODY = 200_000;
// Message-IDs: <...> tokens only.
const ids = (v: unknown) => (typeof v === "string" ? (oneLine(v).match(/<[^<>\s]{1,250}>/g) ?? []).slice(-30).join(" ") : "");

/** { account, to, cc?, subject, body, threadId?, inReplyTo?, references? }: sends plain-text mail from that account. */
export const POST: RequestHandler = async ({ request: req }) => {
  const access = await accountAccess(req, "write");
  if ("denied" in access) return access.denied;
  const b = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!b || !isGid(b.account)) return fail(400, "Pick an account to send from.");
  const account = (await googleAccounts(access.account.id)).find((a) => a.id === b.account);
  if (!account) return fail(404, "That Google account isn't connected.");
  const to = cleanRecipients(b.to, true);
  if (!to) return fail(400, "Check the To addresses.");
  const cc = cleanRecipients(b.cc, false);
  if (cc === null) return fail(400, "Check the Cc addresses.");
  const subject = typeof b.subject === "string" ? oneLine(b.subject).slice(0, 500) : "";
  const body = typeof b.body === "string" ? b.body.slice(0, MAX_BODY) : "";
  if (!subject && !body.trim()) return fail(400, "Write something first.");
  const threadId = b.threadId == null || b.threadId === "" ? undefined : isGid(b.threadId) ? b.threadId : null;
  if (threadId === null) return fail(400, "Bad thread.");
  try {
    const r = await send(access.account.id, account, { to, cc, subject, body, inReplyTo: ids(b.inReplyTo), references: ids(b.references) }, threadId);
    return Response.json(r, { headers: NO_STORE });
  } catch (e) {
    if (e instanceof GoogleError) return fail(502, e.message);
    throw e;
  }
};
