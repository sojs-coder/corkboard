import { redirect } from "@sveltejs/kit";
import type { PageServerLoad } from "./$types";
import { currentAccount } from "#lib/access";
import { accountsConfig } from "#lib/accounts/config";
import { accountsReady } from "#lib/accounts/db";
import { authMode, isSignedIn } from "#lib/auth";

// Runs per request: sign-in state and settings are read at request time.
export const load: PageServerLoad = async () => {
  if (accountsConfig().mode !== "off") {
    if (accountsConfig().mode !== "on" || !(await accountsReady())) return { unavailable: true as const };
    if (await currentAccount()) redirect(307, "/");
    return { unavailable: false as const, withEmail: true, misconfigured: false };
  }
  if (await isSignedIn()) redirect(307, "/");
  return { unavailable: false as const, withEmail: false, misconfigured: authMode() === "misconfigured" };
};
