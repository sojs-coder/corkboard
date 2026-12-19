import { redirect } from "@sveltejs/kit";
import type { PageServerLoad } from "./$types";
import { currentAccount } from "#lib/access";
import { accountsConfig } from "#lib/accounts/config";
import { accountsReady, pool } from "#lib/accounts/db";
import { authMode, isSignedIn } from "#lib/auth";
import { getStore } from "#lib/store";
import { AccountStore } from "#lib/store/account";

// Runs per request: sign-in state and settings are read at request time.
export const load: PageServerLoad = async () => {
  if (accountsConfig().mode !== "off") {
    if (accountsConfig().mode !== "on" || !(await accountsReady())) return { unavailable: true as const };
    const account = await currentAccount();
    if (!account) redirect(307, "/login");
    const board = await new AccountStore(pool(), account.id).getBoard();
    return { unavailable: false as const, board, canSignOut: true, accountLink: true, fileBase: "/api/v2/files" };
  }
  if (!(await isSignedIn())) redirect(307, "/login");
  const board = await (await getStore()).getBoard();
  return { unavailable: false as const, board, canSignOut: authMode() === "password", accountLink: false, fileBase: "/api/files" };
};
