import { error, redirect } from "@sveltejs/kit";
import type { PageServerLoad } from "./$types";
import { currentAccount } from "#lib/access";
import { accountsConfig } from "#lib/accounts/config";
import { people } from "#lib/accounts/contacts";
import { accountsReady } from "#lib/accounts/db";
import { googleAccounts, googleConfigured } from "#lib/google/auth";
import { ACCOUNT_COLORS, personEmails } from "#lib/google/gmail";

export const load: PageServerLoad = async () => {
  const cfg = accountsConfig();
  if (cfg.mode === "off") error(404, "Not found");
  if (cfg.mode !== "on" || !(await accountsReady())) return { state: "unavailable" as const, accounts: [], people: [] };
  const account = await currentAccount();
  if (!account) redirect(307, "/login");
  if (!googleConfigured()) return { state: "unconfigured" as const, accounts: [], people: [] };
  const [accounts, ppl] = await Promise.all([googleAccounts(account.id), people(account.id)]);
  return {
    state: accounts.length ? ("ok" as const) : ("none" as const),
    accounts: accounts.map((a, i) => ({ id: a.id, email: a.email, color: ACCOUNT_COLORS[i % ACCOUNT_COLORS.length] })),
    people: personEmails(ppl),
  };
};
