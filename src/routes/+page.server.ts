import { redirect } from "@sveltejs/kit";
import type { PageServerLoad } from "./$types";
import { currentAccount } from "#lib/access";
import { listBoards } from "#lib/accounts/boards";
import { accountsConfig } from "#lib/accounts/config";
import { accountsReady } from "#lib/accounts/db";
import { authMode, isSignedIn } from "#lib/auth";
import { getStore } from "#lib/store";

// Runs per request: sign-in state and settings are read at request time.
export const load: PageServerLoad = async () => {
  if (accountsConfig().mode !== "off") {
    if (accountsConfig().mode !== "on" || !(await accountsReady())) return { mode: "unavailable" as const };
    const account = await currentAccount();
    if (!account) redirect(307, "/login");
    return { mode: "accounts" as const, email: account.email, boards: await listBoards(account.id) };
  }
  if (!(await isSignedIn())) redirect(307, "/login");
  const board = await (await getStore()).getBoard();
  return { mode: "single" as const, board, canSignOut: authMode() === "password", fileBase: "/api/files" };
};
