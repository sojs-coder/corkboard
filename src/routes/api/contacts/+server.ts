import type { RequestHandler } from "./$types";
import { accountAccess } from "#lib/access";
import { contactCopies, contactNames, syncContact } from "#lib/accounts/contacts";
import { mergeContacts } from "#lib/contacts";
import { cleanContact } from "#lib/validate";

const NO_STORE = { "Cache-Control": "no-store" };
const bad = (error: string) => Response.json({ error }, { status: 400, headers: NO_STORE });

/**
 * People across the account's boards. With ?name=, that person's copies and
 * their combined details; without, everyone, for suggestions.
 */
export const GET: RequestHandler = async ({ request: req, url }) => {
  const access = await accountAccess(req, "read");
  if ("denied" in access) return access.denied;
  const name = url.searchParams.get("name")?.slice(0, 160).trim();
  if (!name) return Response.json({ people: await contactNames(access.account.id) }, { headers: NO_STORE });
  const copies = await contactCopies(access.account.id, name);
  return Response.json(
    {
      copies: copies.map(({ boardId, boardName, itemId }) => ({ boardId, boardName, itemId })),
      merged: copies.length ? mergeContacts(copies.map((c) => c.contact)) : null,
    },
    { headers: NO_STORE },
  );
};

/** Saves one person's details to every copy of them on the account's boards. */
export const PUT: RequestHandler = async ({ request: req }) => {
  const access = await accountAccess(req, "write");
  if ("denied" in access) return access.denied;
  const body = (await req.json().catch(() => null)) as { name?: unknown; contact?: unknown } | null;
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  if (!name || name.length > 160) return bad("Give the contact a name of 1 to 160 characters.");
  const contact = cleanContact(body?.contact);
  if (!contact) return bad("Those contact details aren't valid.");
  return Response.json({ updated: await syncContact(access.account.id, name, contact) }, { headers: NO_STORE });
};
