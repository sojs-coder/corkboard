import { error, redirect } from "@sveltejs/kit";
import type { PageServerLoad } from "./$types";
import { currentAccount } from "#lib/access";
import { accountsConfig } from "#lib/accounts/config";
import { contactNames } from "#lib/accounts/contacts";
import { accountsReady } from "#lib/accounts/db";
import { itemRefs } from "#lib/accounts/itemRefs";
import { listColumns, listTasks } from "#lib/accounts/sheets";
import { liftAllTodos, todoTies } from "#lib/accounts/todos";
import { draftTablesReady } from "#lib/accounts/tables";

/** Every task the account can see, the Tasks sheet's columns, and what its pickers offer. */
export const load: PageServerLoad = async ({ cookies }) => {
  const cfg = accountsConfig();
  if (cfg.mode === "off") error(404, "Not found");
  if (cfg.mode !== "on" || !(await accountsReady())) return { unavailable: true as const };
  const account = await currentAccount();
  if (!account) redirect(307, "/login");
  // Every to-do card's lines become tasks first, so this is the one list of them all.
  await liftAllTodos(account.id);
  if (await draftTablesReady()) redirect(307, "/tables?table=tasks");
  const [tasks, columns, people, items, ties] = await Promise.all([
    listTasks(account.id),
    listColumns(account.id, "tasks"),
    contactNames(account.id),
    itemRefs(account.id),
    todoTies(account.id),
  ]);
  // Board groups folded to one row (set by the page); read here so they render folded with no flash.
  let folded: string[] = [];
  try {
    const v: unknown = JSON.parse(cookies.get("cb-tasks-folded") ?? "[]");
    if (Array.isArray(v)) folded = v.filter((x): x is string => typeof x === "string").slice(0, 200);
  } catch {}
  return { unavailable: false as const, tasks, columns, people: people.map((p) => p.name), items, ties, folded };
};
