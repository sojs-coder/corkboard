import type { PageServerLoad } from "./$types";
import { redirect } from "@sveltejs/kit";
import { currentAccount } from "#lib/access";
import { accountsConfig } from "#lib/accounts/config";
import { accountsReady } from "#lib/accounts/db";
import { listRoutines, listSessions } from "#lib/accounts/sessions";

export const load: PageServerLoad = async () => {
  if (accountsConfig().mode !== "on" || !(await accountsReady())) return { sessions: [], routines: [] };
  const account = await currentAccount();
  if (!account) redirect(303, "/login");
  const [sessions, routines] = await Promise.all([listSessions(account.id), listRoutines(account.id)]);
  return { sessions, routines };
};
