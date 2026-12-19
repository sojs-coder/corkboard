import { error, redirect } from "@sveltejs/kit";
import type { PageServerLoad } from "./$types";
import { currentAccount } from "#lib/access";
import { listBoards, listMembers, listShareCodes } from "#lib/accounts/boards";
import { accountsConfig } from "#lib/accounts/config";
import { accountsReady } from "#lib/accounts/db";
import { isId } from "#lib/validate";

/** Sharing settings for one board: members for everyone on it, codes for the owner. */
export const load: PageServerLoad = async ({ params }) => {
  const cfg = accountsConfig();
  if (cfg.mode === "off") error(404, "Not found");
  if (cfg.mode !== "on" || !(await accountsReady())) return { unavailable: true as const };
  const account = await currentAccount();
  if (!account) redirect(307, "/login");
  const { id } = params;
  const board = isId(id) ? (await listBoards(account.id)).find((b) => b.id === id) : undefined;
  const members = board ? await listMembers(account.id, id) : null;
  if (!board || !members) error(404, "Not found");
  const codes = board.role === "owner" ? ((await listShareCodes(account.id, id)) ?? []) : [];
  return { unavailable: false as const, board, members, codes, me: account.id };
};
