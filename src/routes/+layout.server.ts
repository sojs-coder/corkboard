import type { LayoutServerLoad } from "./$types";
import { currentAccount } from "#lib/access";
import { accountsConfig } from "#lib/accounts/config";
import { accountsReady } from "#lib/accounts/db";
import { nav } from "#lib/accounts/sheets";

/** The sidebar, for signed-in accounts; null elsewhere (login, single-board mode). */
export const load: LayoutServerLoad = async () => {
  if (accountsConfig().mode !== "on" || !(await accountsReady())) return { nav: null };
  const account = await currentAccount();
  return { nav: account ? await nav(account.id) : null };
};
