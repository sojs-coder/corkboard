import { error, redirect } from "@sveltejs/kit";
import type { PageServerLoad } from "./$types";
import { currentAccount } from "#lib/access";
import { accountsConfig } from "#lib/accounts/config";
import { accountsReady } from "#lib/accounts/db";
import { listInvites, listTokens } from "#lib/accounts/service";

export const load: PageServerLoad = async () => {
  const cfg = accountsConfig();
  if (cfg.mode === "off") error(404, "Not found");
  if (cfg.mode !== "on" || !(await accountsReady())) return { unavailable: true as const };
  const account = await currentAccount();
  if (!account) redirect(307, "/login");
  return {
    unavailable: false as const,
    email: account.email,
    isOwner: account.isOwner,
    initialTokens: await listTokens(account.id),
    initialInvites: account.isOwner ? await listInvites(account.id) : [],
  };
};
