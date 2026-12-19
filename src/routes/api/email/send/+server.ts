import type { RequestHandler } from "./$types";
import { accountAccess } from "#lib/access";
import { GoogleError, googleAccounts } from "#lib/google/auth";
import { cleanRecipients, isGid, oneLine, send, type OutFile } from "#lib/google/gmail";

const NO_STORE = { "Cache-Control": "no-store" };
const fail = (status: number, error: string) => Response.json({ error }, { status, headers: NO_STORE });
const MAX_BODY = 200_000;
/** Gmail refuses messages over 25 MB once encoded; base64 adds a third. */
const MAX_FILES_BYTES = 18 * 1024 * 1024;

function cleanFiles(v: unknown): OutFile[] | null {
  if (v == null) return [];
  if (!Array.isArray(v) || v.length > 20) return null;
  let total = 0;
  const out: OutFile[] = [];
  for (const f of v as Record<string, unknown>[]) {
    if (!f || typeof f.name !== "string" || typeof f.data !== "string" || !/^[A-Za-z0-9+/]*={0,2}$/.test(f.data)) return null;
    total += (f.data.length * 3) / 4;
    out.push({ name: f.name, mime: typeof f.mime === "string" ? f.mime : "", data: f.data });
  }
  return total > MAX_FILES_BYTES ? null : out;
}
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
  const files = cleanFiles(b.files);
  if (!files) return fail(400, "Attachments are limited to 18 MB in total.");
  if (!subject && !body.trim() && !files.length) return fail(400, "Write something first.");
  const threadId = b.threadId == null || b.threadId === "" ? undefined : isGid(b.threadId) ? b.threadId : null;
  if (threadId === null) return fail(400, "Bad thread.");
  try {
    const r = await send(access.account.id, account, { to, cc, subject, body, files, inReplyTo: ids(b.inReplyTo), references: ids(b.references) }, threadId);
    return Response.json(r, { headers: NO_STORE });
  } catch (e) {
    if (e instanceof GoogleError) return fail(502, e.message);
    throw e;
  }
};
