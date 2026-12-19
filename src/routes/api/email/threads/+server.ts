import type { RequestHandler } from "./$types";
import { accountAccess } from "#lib/access";
import { people } from "#lib/accounts/contacts";
import { googleAccounts, googleConfigured } from "#lib/google/auth";
import { inbox, isGid, personEmails } from "#lib/google/gmail";

const NO_STORE = { "Cache-Control": "no-store" };
const MAX_PEOPLE_Q = 60;

/**
 * Inbox threads from every connected Google account, newest first.
 * ?filter=all|unread|people, ?acct=<google account id>, ?q=<Gmail search>,
 * ?tokens=<JSON {accountId: pageToken}> for the next page.
 */
export const GET: RequestHandler = async ({ request: req, url }) => {
  const access = await accountAccess(req, "read");
  if ("denied" in access) return access.denied;
  if (!googleConfigured()) return Response.json({ error: "Google isn't set up on this server." }, { status: 503, headers: NO_STORE });
  const id = access.account.id;
  let accounts = await googleAccounts(id);
  const acct = url.searchParams.get("acct");
  if (acct) accounts = accounts.filter((a) => a.id === acct);

  let tokens: Record<string, string> | undefined;
  const rawTokens = url.searchParams.get("tokens");
  if (rawTokens) {
    try {
      const t = JSON.parse(rawTokens) as unknown;
      if (!t || typeof t !== "object" || Array.isArray(t)) throw 0;
      tokens = Object.fromEntries(Object.entries(t).filter(([k, v]) => isGid(k) && typeof v === "string" && v.length < 200));
    } catch {
      return Response.json({ error: "Bad page tokens." }, { status: 400, headers: NO_STORE });
    }
  }

  const filter = url.searchParams.get("filter");
  let q = (url.searchParams.get("q") ?? "").slice(0, 500).trim();
  if (filter === "people") {
    const emails = personEmails(await people(id)).slice(0, MAX_PEOPLE_Q).map((p) => p.email.replace(/[{}()"\s]/g, ""));
    if (!emails.length) return Response.json({ threads: [], tokens: {}, errors: [] }, { headers: NO_STORE });
    q = `${q} from:{${emails.join(" ")}}`.trim();
  }
  const r = await inbox(id, accounts, { q: q || undefined, unread: filter === "unread", tokens });
  return Response.json(r, { headers: NO_STORE });
};
