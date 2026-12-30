import { error, redirect } from "@sveltejs/kit";
import type { PageServerLoad } from "./$types";
import { boardStoreFor, currentAccount } from "#lib/access";
import { listBoards } from "#lib/accounts/boards";
import { accountsConfig } from "#lib/accounts/config";
import { accountsReady } from "#lib/accounts/db";
import { contactNames } from "#lib/accounts/contacts";
import { itemRefs } from "#lib/accounts/itemRefs";
import { listColumns, listTasks } from "#lib/accounts/sheets";
import { isId } from "#lib/validate";
import { liftBoardTodos } from "#lib/accounts/todos";
import { listSessions } from "#lib/accounts/sessions";
import { taskBoardInfo } from "#lib/accounts/taskBoards";
import { boardLanding, draftTablesReady } from "#lib/accounts/tables";

/** One board, for its members only; anyone else gets a plain 404. */
export const load: PageServerLoad = async ({ params, url }) => {
  const cfg = accountsConfig();
  if (cfg.mode === "off") error(404, "Not found");
  if (cfg.mode !== "on" || !(await accountsReady())) return { unavailable: true as const };
  const account = await currentAccount();
  if (!account) redirect(307, "/login");
  const { id } = params;
  const found = isId(id) ? await boardStoreFor(account.id, id) : null;
  const boards = found ? await listBoards(account.id) : [];
  const info = boards.find((b) => b.id === id);
  if (!found || !info) error(404, "Not found");
  // To-do cards written before their lines were tasks: lift them before tasks load.
  await liftBoardTodos(account.id, id, (await found.store.getBoard()).items);
  // The board is a project now. A link to one of its cards opens that card's row.
  if (await draftTablesReady()) redirect(307, await boardLanding(id, url.searchParams.get("item") ?? url.searchParams.get("card") ?? undefined));
  const taskBoard = await taskBoardInfo(account.id, id);
  const [columns, tasks, people, refs, sessions] = await Promise.all([
    listColumns(account.id, `board:${id}`),
    listTasks(account.id, { boardId: id }),
    contactNames(account.id),
    itemRefs(account.id),
    // A task's board shows that task's sessions; any other board, its own.
    listSessions(account.id, 50, taskBoard ? { taskId: taskBoard.taskId } : { boardId: id }),
  ]);
  return {
    unavailable: false as const,
    board: await found.store.getBoard(),
    boardId: id,
    boardName: info.name,
    taskBoard,
    sessions,
    github: info.github,
    boards: boards.map((b) => ({ id: b.id, name: b.name })),
    role: found.role,
    fileBase: `/api/v2/boards/${encodeURIComponent(id)}/files`,
    columns,
    tasks,
    people: people.map((p) => p.name),
    // Other boards' items, for "Linked rows"; this board's come live from the board itself.
    itemRefs: refs.filter((r) => r.boardId !== id),
  };
};
