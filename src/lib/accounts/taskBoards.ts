import { randomUUID } from "node:crypto";
import type { Item } from "../types";
import type { Task } from "../sheets";
import { placeNew } from "../mcp/board";
import { BoardDbStore } from "../store/account";
import { MAX_TEXT } from "../validate";
import { cleanBoardName } from "./boards";
import { newId } from "./core.mjs";
import { pool } from "./db";
import { getTask } from "./sheets";

// A task's own board: a real board (sheet, string, MCP and all) tied to the
// task, listed under the board the task is on. Made the first time it's opened.

/** The task's card on its board has a fixed id, so opening the board can refresh it. */
const cardId = (taskId: string) => `task-${taskId}`.slice(0, 64);
const cardText = (t: Task) => (t.notes.trim() ? `${t.title}\n${t.notes}` : t.title).slice(0, MAX_TEXT);

export type TaskBoardInfo = { taskId: string; parentId: string | null; parentName: string | null; startable: boolean };

/** What a task board's page needs to know about its task, or null for an ordinary board. */
export async function taskBoardInfo(accountId: string, boardId: string): Promise<TaskBoardInfo | null> {
  const r = await pool().query<{ task_id: string; parent_id: string | null; parent_name: string | null }>(
    `select b.task_id, b.parent_id, p.name as parent_name from cb_boards b left join cb_boards p on p.id = b.parent_id
     where b.id = $1 and b.task_id is not null`, [boardId]);
  const row = r.rows[0];
  if (!row) return null;
  const task = await getTask(accountId, row.task_id);
  return { taskId: row.task_id, parentId: row.parent_id, parentName: row.parent_name, startable: !!task?.github?.issue && !task.github.pr };
}

/** Opens a task's board, making it on first open. Its id, or null when the task isn't the account's. */
export async function openTaskBoard(accountId: string, taskId: string): Promise<string | null> {
  const task = await getTask(accountId, taskId);
  if (!task) return null;
  const found = await pool().query<{ id: string }>("select id from cb_boards where task_id = $1", [taskId]);
  if (found.rows[0]) {
    const id = found.rows[0].id;
    await join(accountId, id);
    await refreshCard(id, task);
    return id;
  }
  const id = newId();
  const name = cleanBoardName(task.title.slice(0, 80)) ?? "Task";
  const client = await pool().connect();
  try {
    await client.query("begin");
    const made = await client.query(
      `insert into cb_boards (id, name, created_by, task_id, parent_id, color)
       values ($1, $2, $3, $4, $5, coalesce((select color from cb_boards where id = $5), '#9bc7ff'))
       on conflict (task_id) where task_id is not null do nothing`,
      [id, name, accountId, taskId, task.boardId]);
    if (!made.rowCount) {
      await client.query("rollback");
      return openTaskBoard(accountId, taskId); // someone opened it at the same moment
    }
    // Whoever is on the task's board is on its own board too, in the same roles.
    if (task.boardId)
      await client.query(`insert into cb_board_members (board_id, account_id, role) select $1, account_id, role from cb_board_members where board_id = $2`, [id, task.boardId]);
    await client.query(`insert into cb_board_members (board_id, account_id, role) values ($1, $2, 'owner') on conflict do nothing`, [id, accountId]);
    await client.query("commit");
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  await seed(id, task);
  return id;
}

async function join(accountId: string, boardId: string) {
  await pool().query(`insert into cb_board_members (board_id, account_id, role) values ($1, $2, 'editor') on conflict do nothing`, [boardId, accountId]);
}

async function refreshCard(boardId: string, task: Task) {
  await pool().query(
    `update cb_items set data = data || jsonb_build_object('text', $3::text, 'updatedAt', $4::text), updated_at = now()
     where board_id = $1 and id = $2 and data->>'text' <> $3`,
    [boardId, cardId(task.id), cardText(task), new Date().toISOString()]);
}

/** The task's card in the middle, its GitHub issue and PR and a Sessions card around it, each tied to it. */
async function seed(boardId: string, task: Task) {
  const store = new BoardDbStore(pool(), boardId);
  const board = { items: [] as Item[], links: [] };
  const put = async (it: Item) => { await store.putItem(it); board.items.push(it); return it; };
  const card = await put({ ...placeNew(board, cardId(task.id), { kind: "card", text: cardText(task) }), x: 0, y: 0, w: 300, h: 220 });
  const around: Item[] = [];
  const g = task.github;
  if (g?.issue) around.push(await put({ ...placeNew(board, randomUUID(), { kind: "link", text: `#${g.issue} ${task.title.replace(/^#\d+\s+/, "")}\nhttps://github.com/${g.repo}/issues/${g.issue}` }), x: -380, y: -40 }));
  if (g?.pr) around.push(await put({ ...placeNew(board, randomUUID(), { kind: "link", text: `PR #${g.pr}\n${g.url ?? `https://github.com/${g.repo}/pull/${g.pr}`}` }), x: -380, y: 170 }));
  around.push(await put({ ...placeNew(board, randomUUID(), { kind: "card", text: "Sessions" }), kind: "sessions", x: 380, y: -40, w: 280, h: 220, pin: "yellow" }));
  for (const it of around) await store.putLink({ id: randomUUID(), from: card.id, to: it.id, color: "red" });
}
