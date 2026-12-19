import { error, redirect } from "@sveltejs/kit";
import type { PageServerLoad } from "./$types";
import { boardStoreFor, currentAccount } from "#lib/access";
import { listBoards } from "#lib/accounts/boards";
import { accountsConfig } from "#lib/accounts/config";
import { accountsReady } from "#lib/accounts/db";
import { isId } from "#lib/validate";

/** One board, for its members only; anyone else gets a plain 404. */
export const load: PageServerLoad = async ({ params }) => {
  const cfg = accountsConfig();
  if (cfg.mode === "off") error(404, "Not found");
  if (cfg.mode !== "on" || !(await accountsReady())) return { unavailable: true as const };
  const account = await currentAccount();
  if (!account) redirect(307, "/login");
  const { id } = params;
  const found = isId(id) ? await boardStoreFor(account.id, id) : null;
  const boards = found ? await listBoards(account.id) : [];
  const info = boards.find((b) => b.id === id);
  if (!found || !info) error(404, "Not found");
  return {
    unavailable: false as const,
    board: await found.store.getBoard(),
    boardId: id,
    boardName: info.name,
    github: info.github,
    boards: boards.map((b) => ({ id: b.id, name: b.name })),
    role: found.role,
    fileBase: `/api/v2/boards/${encodeURIComponent(id)}/files`,
  };
};
