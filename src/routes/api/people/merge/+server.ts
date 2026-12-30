import { isNativeDataConflict, nativeDataConflictResponse } from "#lib/accounts/table-conflict";
import type { RequestHandler } from "./$types";
import { accountAccess } from "#lib/access";
import { contactCopies, mergeDuplicates, mergePeople } from "#lib/accounts/contacts";

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * { names, keep }: those people become one named keep. No names: same-name cards
 * on each board merge. `board` limits either to one project. `preview` with
 * names changes nothing and says which cards an account-wide merge would reach.
 */
export const POST: RequestHandler = async ({ request: req }) => {
  const access = await accountAccess(req, "write");
  if ("denied" in access) return access.denied;
  const b = (await req.json().catch(() => null)) as { names?: unknown; keep?: unknown; board?: unknown; preview?: unknown } | null;
  const board = typeof b?.board === "string" && b.board ? b.board : undefined;
  try {
    if (!b?.names) return Response.json({ removed: await mergeDuplicates(access.account.id, { board }) }, { headers: NO_STORE });
    const names = Array.isArray(b.names) ? b.names.filter((n): n is string => typeof n === "string").slice(0, 50) : [];
    if (b.preview) {
      const copies = (await Promise.all(names.map((n) => contactCopies(access.account.id, n)))).flat();
      return Response.json({ cards: new Set(copies.map((c) => `${c.boardId}/${c.itemId}`)).size, projects: [...new Set(copies.map((c) => c.boardName))] }, { headers: NO_STORE });
    }
    if (typeof b.keep !== "string" || !(await mergePeople(access.account.id, names, b.keep, board)))
      return Response.json({ error: "Pick at least two people and the name to keep." }, { status: 400, headers: NO_STORE });
    return Response.json({ ok: true }, { headers: NO_STORE });
  } catch (e) { if (isNativeDataConflict(e)) return nativeDataConflictResponse(); throw e; }
};
