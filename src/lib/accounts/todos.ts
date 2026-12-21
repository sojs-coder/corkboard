import { randomUUID } from "node:crypto";
import type { Item } from "../types";
import type { Task } from "../sheets";
import { todoParts } from "../components/text";
import { placeNew } from "../mcp/board";
import { BoardDbStore } from "../store/account";
import { cleanNewItem } from "../validate";
import { getBoardInfo } from "./boards";
import { pool } from "./db";
import { createTask, updateTask } from "./sheets";
import { afterTaskChange } from "./taskHooks";

// A to-do card's list is its tasks (cb_tasks with item_id = the card). Lines
// written on the card (the editor's new lines, an MCP pin, a card from before
// this) become tasks attached to it, and the card keeps only its title.

/** Turns a to-do card's text lines into its tasks, leaving the card its title. The card as it is now. */
export async function liftTodo(accountId: string, boardId: string, item: Item): Promise<Item> {
  if (item.kind !== "todo") return item;
  const { title, tasks } = todoParts(item.text);
  if (!tasks.length) return item;
  // Only the request that clears the lines makes the tasks, so two at once can't double them.
  const r = await pool().query<{ data: Item }>(
    `update cb_items set data = data || jsonb_build_object('text', $3::text, 'updatedAt', $5::text), updated_at = now()
     where board_id = $1 and id = $2 and data->>'text' = $4 returning data`,
    [boardId, item.id, title || "To do", item.text, new Date().toISOString()]);
  if (!r.rows[0]) return item;
  for (const t of tasks) {
    const task = await createTask(accountId, { title: t.text.slice(0, 300), status: t.done ? "done" : "todo", boardId, itemId: item.id, src: "you" });
    if (task) await afterTaskChange(accountId, task, "created");
  }
  return r.rows[0].data;
}

/** liftTodo for every to-do card on a board that still has lines. True if any changed. */
export async function liftBoardTodos(accountId: string, boardId: string, items: Item[]): Promise<boolean> {
  const todo = items.filter((i) => i.kind === "todo" && todoParts(i.text).tasks.length);
  for (const i of todo) await liftTodo(accountId, boardId, i);
  return todo.length > 0;
}

/** liftTodo for every to-do card on every board the account is on (the Tasks page shows them all). */
export async function liftAllTodos(accountId: string): Promise<void> {
  const r = await pool().query<{ board_id: string; data: Item }>(
    `select board_id, data from cb_items where data->>'kind' = 'todo' and position(E'\\n' in data->>'text') > 0
       and board_id in (select board_id from cb_board_members where account_id = $1)`, [accountId]);
  for (const x of r.rows) await liftTodo(accountId, x.board_id, x.data);
}

/** Each to-do card tied by string to a card that isn't a to-do, oldest list first (by its first task). */
export async function todoTies(accountId: string): Promise<{ card: string; todo: string }[]> {
  const r = await pool().query<{ card: string; todo: string }>(
    `select e.card, e.todo from (
       select l.board_id, case when a.data->>'kind' = 'todo' then b.id else a.id end as card, case when a.data->>'kind' = 'todo' then a.id else b.id end as todo
       from cb_links l
       join cb_items a on a.board_id = l.board_id and a.id = l.from_id
       join cb_items b on b.board_id = l.board_id and b.id = l.to_id
       where l.board_id in (select board_id from cb_board_members where account_id = $1)
         and (a.data->>'kind' = 'todo') <> (b.data->>'kind' = 'todo')) e
     order by (select min(created_at) from cb_tasks x where x.board_id = e.board_id and x.item_id = e.todo) nulls last, e.todo`,
    [accountId]);
  return r.rows;
}

/**
 * Where a task should live: nowhere (loose), a board's list, a to-do card, or a card,
 * which means the to-do tied to it (the one given, else the oldest), made and tied when there's none.
 */
export type PinTarget = { boardId: string; cardId?: string; todoId?: string } | null;

/** Pins a task. Null when the task, board or card isn't the account's. */
export async function pinTask(accountId: string, taskId: string, to: PinTarget): Promise<Task | null> {
  if (!to) return updateTask(accountId, taskId, { boardId: null, itemId: null });
  if (!(await getBoardInfo(accountId, to.boardId))) return null;
  if (!to.cardId) return updateTask(accountId, taskId, { boardId: to.boardId, itemId: null });
  const store = new BoardDbStore(pool(), to.boardId);
  const board = await store.getBoard();
  const card = board.items.find((i) => i.id === to.cardId);
  if (!card) return null;
  let todoId = card.kind === "todo" ? card.id : null;
  if (!todoId) {
    const tied = (await todoTies(accountId)).filter((t) => t.card === card.id).map((t) => t.todo);
    todoId = to.todoId && tied.includes(to.todoId) ? to.todoId : tied[0] ?? null;
  }
  if (!todoId) {
    const todo = cleanNewItem(placeNew(board, randomUUID(), { kind: "todo", text: "To do", nearId: card.id }));
    if (!todo) return null;
    await store.putItem(todo);
    await store.putLink({ id: randomUUID(), from: card.id, to: todo.id, color: "red" });
    todoId = todo.id;
  }
  return updateTask(accountId, taskId, { boardId: to.boardId, itemId: todoId });
}
