import { error, redirect } from "@sveltejs/kit";
import type { PageServerLoad } from "./$types";
import { currentAccount } from "#lib/access";
import { accountsConfig } from "#lib/accounts/config";
import { duplicateCount, people } from "#lib/accounts/contacts";
import { accountsReady } from "#lib/accounts/db";
import { itemRefs } from "#lib/accounts/itemRefs";
import { listColumns, listTasks, peopleFields } from "#lib/accounts/sheets";
import { draftTablesReady } from "#lib/accounts/tables";

/** Everyone on the account's boards, one row per person, with the People sheet's own columns. */
export const load: PageServerLoad = async () => {
  const cfg = accountsConfig();
  if (cfg.mode === "off") error(404, "Not found");
  if (cfg.mode !== "on" || !(await accountsReady())) return { unavailable: true as const };
  const account = await currentAccount();
  if (!account) redirect(307, "/login");
  if (await draftTablesReady()) redirect(307, "/tables?table=people");
  const [list, columns, fields, tasks, items, dupes] = await Promise.all([
    people(account.id),
    listColumns(account.id, "people"),
    peopleFields(account.id),
    listTasks(account.id),
    itemRefs(account.id),
    duplicateCount(account.id),
  ]);
  return {
    unavailable: false as const,
    people: list,
    dupes,
    columns,
    fields,
    // Only what the Open tasks column needs.
    tasks: tasks.filter((t) => t.status !== "done").map((t) => ({ id: t.id, title: t.title, status: t.status, people: t.people, itemId: t.itemId })),
    items,
  };
};
