import type { RequestHandler } from "./$types";
import { accountAccess } from "#lib/access";
import { people } from "#lib/accounts/contacts";
import { GoogleError, googleAccounts, googleConfigured } from "#lib/google/auth";
import { peopleActivity, personEmails } from "#lib/google/gmail";

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * For each person with an email (first 60): threads with them across the
 * connected Google accounts (up to 50 per account; capped=true if more)
 * and the latest one's time (ms). Cached in memory for 10 minutes.
 */
export const GET: RequestHandler = async ({ request: req }) => {
  const access = await accountAccess(req, "read");
  if ("denied" in access) return access.denied;
  if (!googleConfigured()) return Response.json({ people: [] }, { headers: NO_STORE });
  const id = access.account.id;
  const [accounts, ppl] = await Promise.all([googleAccounts(id), people(id)]);
  if (!accounts.length) return Response.json({ people: [] }, { headers: NO_STORE });
  try {
    return Response.json({ people: await peopleActivity(id, accounts, personEmails(ppl)) }, { headers: NO_STORE });
  } catch (e) {
    if (e instanceof GoogleError) return Response.json({ error: e.message }, { status: 502, headers: NO_STORE });
    throw e;
  }
};
