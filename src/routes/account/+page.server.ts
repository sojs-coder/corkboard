import { error, redirect } from "@sveltejs/kit";
import type { PageServerLoad } from "./$types";
import { currentAccount } from "#lib/access";
import { accountsConfig } from "#lib/accounts/config";
import { accountsReady } from "#lib/accounts/db";
import { listTokens } from "#lib/accounts/service";
import { canStoreTokens, githubAccount } from "#lib/accounts/github";
import { googleAccounts, googleConfigured } from "#lib/google/auth";

export const load: PageServerLoad = async () => {
  const cfg = accountsConfig();
  if (cfg.mode === "off") error(404, "Not found");
  if (cfg.mode !== "on" || !(await accountsReady())) return { unavailable: true as const };
  const account = await currentAccount();
  if (!account) redirect(307, "/login");
  return { unavailable: false as const, email: account.email, initialTokens: await listTokens(account.id),
    github: await githubAccount(account.id),
    canStoreGithub: canStoreTokens(),
    google: {
      configured: googleConfigured(),
      accounts: googleConfigured() ? (await googleAccounts(account.id)).map((g) => ({ id: g.id, email: g.email })) : [],
    },
  };
};
