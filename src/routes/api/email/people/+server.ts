import { randomUUID } from "node:crypto";
import type { RequestHandler } from "./$types";
import { accountAccess, boardStoreFor } from "#lib/access";
import { people, syncContact } from "#lib/accounts/contacts";
import { addEmails, contactKey } from "#lib/contacts";
import { emptyContact, placeNew } from "#lib/mcp/board";
import { isId } from "#lib/validate";

const NO_STORE = { "Cache-Control": "no-store" };
const fail = (status: number, error: string) => Response.json({ error }, { status, headers: NO_STORE });
const EMAIL = /^[^@\s<>,;"]+@[^@\s<>,;"]+\.[^@\s<>,;"]+$/;

/** { board, name, email }: pins a contact card for an email sender. Returns the person's name (existing one if the email is known). */
export const POST: RequestHandler = async ({ request: req }) => {
  const access = await accountAccess(req, "write");
  if ("denied" in access) return access.denied;
  const b = (await req.json().catch(() => null)) as { board?: unknown; name?: unknown; email?: unknown } | null;
  const email = typeof b?.email === "string" ? b.email.trim().toLowerCase() : "";
  if (!EMAIL.test(email) || email.length > 254) return fail(400, "Bad email address.");
  const name = (typeof b?.name === "string" ? b.name : "").replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ").replace(/\s+/g, " ").trim().slice(0, 120) || email.split("@")[0];
  if (!isId(b?.board)) return fail(400, "Pick a board.");

  const known = (await people(access.account.id)).find((p) => p.contact.email.toLowerCase().split(/[\s,;]+/).includes(email));
  if (known) return Response.json({ name: known.name, email, existed: true }, { headers: NO_STORE });
  // Same name, new address: it's another email for that person, not a new card.
  const same = (await people(access.account.id)).find((p) => contactKey(p.name) === contactKey(name));
  if (same) {
    await syncContact(access.account.id, same.name, { ...same.contact, email: addEmails(same.contact.email, email) });
    return Response.json({ name: same.name, email, existed: true }, { headers: NO_STORE });
  }

  const found = await boardStoreFor(access.account.id, b.board);
  if (!found) return fail(404, "Not found");
  const board = await found.store.getBoard();
  const item = placeNew(board, randomUUID(), { kind: "contact", text: name, contact: { ...emptyContact(), email } });
  await found.store.putItem(item);
  return Response.json({ name, email, existed: false, boardId: found.boardId, itemId: item.id }, { status: 201, headers: NO_STORE });
};
