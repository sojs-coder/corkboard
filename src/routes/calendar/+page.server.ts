import { error, redirect } from "@sveltejs/kit";
import type { PageServerLoad } from "./$types";
import { currentAccount } from "#lib/access";
import { accountsConfig } from "#lib/accounts/config";
import { accountsReady } from "#lib/accounts/db";
import { listTasks } from "#lib/accounts/sheets";
import { googleAccounts, googleConfigured } from "#lib/google/auth";
import { syncGoogleTasks } from "#lib/google/tasks";

export const load: PageServerLoad = async () => {
  const cfg = accountsConfig();
  if (cfg.mode === "off") error(404, "Not found");
  if (cfg.mode !== "on" || !(await accountsReady())) return { unavailable: true as const };
  const account = await currentAccount();
  if (!account) redirect(307, "/login");
  const configured = googleConfigured();
  const accounts = configured ? await googleAccounts(account.id) : [];
  // Pull Google Tasks first, but don't hold the page more than a few seconds for it.
  if (accounts.length) {
    const sync = syncGoogleTasks(account.id).catch((err) => console.error("google tasks sync:", (err as Error).message));
    await Promise.race([sync, new Promise((r) => setTimeout(r, 4000))]);
  }
  const tasks = (await listTasks(account.id)).filter((t) => t.due || t.hardDue)
    .map((t) => ({ id: t.id, title: t.title, status: t.status, due: t.due, hardDue: t.hardDue, boardId: t.boardId, google: !!t.google }));
  return { unavailable: false as const, configured, accounts: accounts.map((a) => ({ id: a.id, email: a.email })), tasks };
};
