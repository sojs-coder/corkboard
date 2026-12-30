import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import type { Column, Fields, Scope, Task, TaskGithub, TaskGoogle, TaskStatus } from "../sheets";
import { cleanAttachments, cleanFields, isDate, MAX_NOTES, sectionsOf, TASK_STATUSES, type TaskAttachment } from "../sheets";
import { contactKey } from "../contacts";
import { pool } from "./db";

// Tasks, custom columns and People fields. A task is visible to an account
// when it's on a board the account belongs to, or it's the account's own
// loose task (board_id null).

const VISIBLE = `(t.board_id in (select board_id from cb_board_members where account_id = $1) or (t.board_id is null and t.account_id = $1))`;
type QueryDb = Pick<Pool,"query">;
const MEMBER = (n: number) => `exists (select 1 from cb_board_members m where m.board_id = $${n} and m.account_id = $1)`;

type TaskRow = {
  id: string; account_id: string; board_id: string | null; item_id: string | null; title: string; notes: string; attachments: TaskAttachment[]; status: TaskStatus;
  due: string | null; hard_due: string | null; people: string[]; src: string; fields: Fields;
  github: TaskGithub | null; google: TaskGoogle | null; position: number; created_at: Date; updated_at: Date;
};
const TASK_COLS = `t.id, t.account_id, t.board_id, t.item_id, t.title, t.notes, t.attachments, t.status, to_char(t.due, 'YYYY-MM-DD') as due,
  to_char(t.hard_due, 'YYYY-MM-DD') as hard_due, t.people, t.src, t.fields, t.github, t.google, t.position, t.created_at, t.updated_at`;
const toTask = (r: TaskRow): Task => ({
  id: r.id, accountId: r.account_id, boardId: r.board_id, itemId: r.item_id, title: r.title, notes: r.notes ?? "", attachments: r.attachments ?? [], status: r.status,
  due: r.due, hardDue: r.hard_due, people: r.people ?? [], src: r.src, fields: r.fields ?? {}, github: r.github, google: r.google,
  position: r.position, createdAt: r.created_at.toISOString(), updatedAt: r.updated_at.toISOString(),
});

export async function listTasks(accountId: string, opts: { boardId?: string } = {}): Promise<Task[]> {
  const r = await pool().query<TaskRow>(
    `select ${TASK_COLS} from cb_tasks t where ${VISIBLE} ${opts.boardId ? "and t.board_id = $2" : ""} order by t.position, t.created_at limit 5000`,
    opts.boardId ? [accountId, opts.boardId] : [accountId],
  );
  return r.rows.map(toTask);
}

export async function getTask(accountId: string, id: string, db: QueryDb = pool()): Promise<Task | null> {
  const r = await db.query<TaskRow>(`select ${TASK_COLS} from cb_tasks t where t.id = $2 and ${VISIBLE}`, [accountId, id]);
  return r.rows[0] ? toTask(r.rows[0]) : null;
}

/** What a client (or the MCP, or a sync) may set on a task. Null when the input isn't valid. */
export type TaskInput = Partial<Pick<Task, "boardId" | "itemId" | "title" | "notes" | "attachments" | "status" | "due" | "hardDue" | "people" | "fields" | "position" | "src" | "github" | "google">>;

export function cleanTaskInput(input: unknown, creating: boolean): TaskInput | null {
  if (!input || typeof input !== "object") return null;
  const o = input as Record<string, unknown>;
  const out: TaskInput = {};
  if ("title" in o) { if (typeof o.title !== "string" || !o.title.trim()) return null; out.title = o.title.trim().slice(0, 500); }
  else if (creating) return null;
  if ("notes" in o) { if (typeof o.notes !== "string") return null; out.notes = o.notes.slice(0, MAX_NOTES); }
  if ("attachments" in o) { const a = cleanAttachments(o.attachments); if (!a) return null; out.attachments = a; }
  if ("status" in o) { const s = TASK_STATUSES.find((x) => x === o.status); if (!s) return null; out.status = s; }
  for (const [k, key] of [["due", "due"], ["hardDue", "hardDue"]] as const) if (k in o) {
    if (o[k] === null || o[k] === "") out[key] = null; else if (isDate(o[k])) out[key] = o[k] as string; else return null;
  }
  if ("boardId" in o) { if (o.boardId !== null && typeof o.boardId !== "string") return null; out.boardId = (o.boardId as string | null) || null; }
  if ("itemId" in o) { if (o.itemId !== null && typeof o.itemId !== "string") return null; out.itemId = (o.itemId as string | null) || null; }
  if ("people" in o) { if (!Array.isArray(o.people)) return null; out.people = [...new Set(o.people.filter((p): p is string => typeof p === "string").map((p) => p.trim().slice(0, 160)).filter(Boolean))].slice(0, 30); }
  if ("fields" in o) { const f = cleanFields(o.fields); if (!f) return null; out.fields = f; }
  if ("position" in o) { if (typeof o.position !== "number" || !Number.isFinite(o.position)) return null; out.position = o.position; }
  return out;
}

async function canUseBoard(accountId: string, boardId: string | null | undefined, db: QueryDb) {
  if (!boardId) return true;
  const r = await db.query(`select ${MEMBER(2)} as ok`, [accountId, boardId]);
  return !!r.rows[0]?.ok;
}

/** Null when the board isn't one of the account's. */
export async function createTask(accountId: string, input: TaskInput & { title: string }, db: QueryDb = pool()): Promise<Task | null> {
  if (!(await canUseBoard(accountId, input.boardId, db))) return null;
  const r = await db.query<{ id: string }>(
    `insert into cb_tasks (id, account_id, board_id, item_id, title, status, due, hard_due, people, src, fields, github, google, position, notes, attachments)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13,
       coalesce($14, (select coalesce(max(position), 0) + 1 from cb_tasks where account_id = $2)), $15, $16)
     returning id`,
    [randomUUID(), accountId, input.boardId ?? null, input.itemId ?? null, input.title, input.status ?? "todo", input.due ?? null,
     input.hardDue ?? null, JSON.stringify(input.people ?? []), input.src ?? "you", JSON.stringify(input.fields ?? {}),
     input.github ? JSON.stringify(input.github) : null, input.google ? JSON.stringify(input.google) : null, input.position ?? null,
     input.notes ?? "", JSON.stringify(input.attachments ?? [])],
  );
  return getTask(accountId, r.rows[0].id, db);
}

/** Fields merge (a key set to null is removed). Null when not visible or moved to a board the account isn't on. */
export async function updateTask(accountId: string, id: string, patch: TaskInput, db: QueryDb = pool()): Promise<Task | null> {
  if ("boardId" in patch && !(await canUseBoard(accountId, patch.boardId, db))) return null;
  const sets: string[] = [];
  const vals: unknown[] = [accountId, id];
  const set = (col: string, v: unknown, cast = "") => { vals.push(v); sets.push(`${col} = $${vals.length}${cast}`); };
  if (patch.title !== undefined) set("title", patch.title);
  if (patch.notes !== undefined) set("notes", patch.notes);
  if (patch.attachments !== undefined) set("attachments", JSON.stringify(patch.attachments), "::jsonb");
  if (patch.status !== undefined) set("status", patch.status);
  if (patch.due !== undefined) set("due", patch.due, "::date");
  if (patch.hardDue !== undefined) set("hard_due", patch.hardDue, "::date");
  if (patch.boardId !== undefined) set("board_id", patch.boardId);
  if (patch.itemId !== undefined) set("item_id", patch.itemId);
  if (patch.people !== undefined) set("people", JSON.stringify(patch.people), "::jsonb");
  if (patch.position !== undefined) set("position", patch.position);
  if (patch.src !== undefined) set("src", patch.src);
  if (patch.github !== undefined) set("github", patch.github ? JSON.stringify(patch.github) : null, "::jsonb");
  if (patch.google !== undefined) set("google", patch.google ? JSON.stringify(patch.google) : null, "::jsonb");
  if (patch.fields !== undefined) {
    vals.push(JSON.stringify(patch.fields));
    sets.push(`fields = jsonb_strip_nulls(t.fields || $${vals.length}::jsonb)`);
  }
  if (!sets.length) return getTask(accountId, id, db);
  const r = await db.query<{ id: string }>(
    `update cb_tasks t set ${sets.join(", ")}, updated_at = now() where t.id = $2 and ${VISIBLE} returning t.id`, vals,
  );
  return r.rows[0] ? getTask(accountId, id, db) : null;
}

export async function deleteTask(accountId: string, id: string, db: QueryDb = pool()): Promise<boolean> {
  const r = await db.query(`delete from cb_tasks t where t.id = $2 and ${VISIBLE}`, [accountId, id]);
  return (r.rowCount ?? 0) > 0;
}

// ---- columns ----------------------------------------------------------------

type ColumnRow = { id: string; scope: Scope; name: string; type: Column["type"]; options: string[]; position: number };
const toColumn = (r: ColumnRow): Column => ({ id: r.id, scope: r.scope, name: r.name, type: r.type, options: r.options ?? [], position: r.position });

/** A board's columns are shared by its members; Tasks and People columns are the account's own. */
export async function scopeAllowed(accountId: string, scope: string): Promise<Scope | null> {
  if (scope === "tasks" || scope === "people") return scope;
  const m = /^board:([A-Za-z0-9_-]{6,64})$/.exec(scope);
  if (!m) return null;
  return (await canUseBoard(accountId, m[1], pool())) ? (scope as Scope) : null;
}

const SCOPE_WHERE = `(c.scope = $2 and (c.scope like 'board:%' or c.account_id = $1))`;

export async function listColumns(accountId: string, scope: Scope): Promise<Column[]> {
  const r = await pool().query<ColumnRow>(`select * from cb_columns c where ${SCOPE_WHERE} order by c.position, c.created_at`, [accountId, scope]);
  return r.rows.map(toColumn);
}

/** Every column the account can see, for the sidebar's sheets and the MCP. */
export async function allColumns(accountId: string): Promise<Column[]> {
  const r = await pool().query<ColumnRow>(
    `select * from cb_columns c where (c.scope in ('tasks', 'people') and c.account_id = $1)
       or substr(c.scope, 7) in (select board_id from cb_board_members where account_id = $1)
     order by c.position, c.created_at`,
    [accountId],
  );
  return r.rows.map(toColumn);
}

export async function createColumn(accountId: string, scope: Scope, input: { name: string; type: Column["type"]; options: string[] }): Promise<Column> {
  const r = await pool().query<ColumnRow>(
    `insert into cb_columns (id, scope, account_id, name, type, options, position)
     values ($1, $2, $3, $4, $5, $6, (select coalesce(max(position), 0) + 1 from cb_columns where scope = $2)) returning *`,
    [randomUUID(), scope, accountId, input.name, input.type, JSON.stringify(input.options)],
  );
  return toColumn(r.rows[0]);
}

async function columnScope(accountId: string, id: string): Promise<Scope | null> {
  const r = await pool().query<{ scope: string; account_id: string }>("select scope, account_id from cb_columns where id = $1", [id]);
  const c = r.rows[0];
  if (!c) return null;
  if (c.scope.startsWith("board:")) return scopeAllowed(accountId, c.scope);
  return c.account_id === accountId ? (c.scope as Scope) : null;
}

export async function updateColumn(accountId: string, id: string, patch: { name?: string; options?: string[]; position?: number }): Promise<Column | null> {
  if (!(await columnScope(accountId, id))) return null;
  const r = await pool().query<ColumnRow>(
    `update cb_columns set name = coalesce($2, name), options = coalesce($3::jsonb, options), position = coalesce($4, position) where id = $1 returning *`,
    [id, patch.name ?? null, patch.options ? JSON.stringify(patch.options) : null, patch.position ?? null],
  );
  return r.rows[0] ? toColumn(r.rows[0]) : null;
}

export async function deleteColumn(accountId: string, id: string): Promise<boolean> {
  if (!(await columnScope(accountId, id))) return false;
  // ponytail: values stay on records under the dead column id; harmless, and an undo could bring them back.
  await pool().query("delete from cb_columns where id = $1", [id]);
  return true;
}

// ---- People fields ------------------------------------------------------------

export async function peopleFields(accountId: string): Promise<Record<string, Fields>> {
  const r = await pool().query<{ person_key: string; fields: Fields }>("select person_key, fields from cb_people_fields where account_id = $1", [accountId]);
  return Object.fromEntries(r.rows.map((x) => [x.person_key, x.fields]));
}

/** Merges into one person's fields (null removes a key). */
export async function setPersonFields(accountId: string, name: string, fields: Fields): Promise<Fields> {
  const r = await pool().query<{ fields: Fields }>(
    `insert into cb_people_fields (account_id, person_key, fields) values ($1, $2, jsonb_strip_nulls($3::jsonb))
     on conflict (account_id, person_key) do update set fields = jsonb_strip_nulls(cb_people_fields.fields || $3::jsonb)
     returning fields`,
    [accountId, contactKey(name), JSON.stringify(fields)],
  );
  return r.rows[0].fields;
}

// ---- sidebar -------------------------------------------------------------------

/** A section is governed by a card (see sectionsOf); size counts what's attached, not the card. */
/** taskBoards: open tasks' own boards, listed under the board their task is on. */
export type NavBoard = { id: string; name: string; color: string; role: string; sections: { card: string; name: string; size: number }[]; taskBoards: { id: string; name: string }[] };
export type Nav = { boards: NavBoard[]; openTasks: number; people: number };

/** Boards (with their card sections), open task count and people count for the sidebar. */
export async function nav(accountId: string): Promise<Nav> {
  const [boards, items, links, open, people] = await Promise.all([
    pool().query<{ id: string; name: string; color: string; role: string; parent_id: string | null; task_id: string | null; task_status: string | null }>(
      `select b.id, b.name, b.color, m.role, b.parent_id, b.task_id, t.status as task_status
       from cb_board_members m join cb_boards b on b.id = m.board_id left join cb_tasks t on t.id = b.task_id
       where m.account_id = $1 order by b.created_at, b.id`,
      [accountId]),
    pool().query<{ board_id: string; id: string; kind: string; text: string; x: number; y: number }>(
      `select i.board_id, i.id, i.data->>'kind' as kind, left(coalesce(i.data->>'text', ''), 200) as text,
         coalesce((i.data->>'x')::float, 0) as x, coalesce((i.data->>'y')::float, 0) as y from cb_items i
       where i.board_id in (select board_id from cb_board_members where account_id = $1)`, [accountId]),
    pool().query<{ board_id: string; from_id: string; to_id: string }>(
      `select board_id, from_id, to_id from cb_links where board_id in (select board_id from cb_board_members where account_id = $1)`, [accountId]),
    pool().query<{ n: number }>(`select count(*)::int as n from cb_tasks t where t.status <> 'done' and ${VISIBLE}`, [accountId]),
    pool().query<{ n: number }>(
      `select count(distinct lower(btrim(regexp_replace(i.data->>'text', '\\s+', ' ', 'g'))))::int as n from cb_items i
       where i.data->>'kind' = 'contact' and i.board_id in (select board_id from cb_board_members where account_id = $1)`, [accountId]),
  ]);
  // A task's board sits under its parent board (top level if it has none the account sees); done tasks' boards drop off.
  const ids = new Set(boards.rows.map((b) => b.id));
  const under = (b: { parent_id: string | null; task_id: string | null }) => !!b.task_id && !!b.parent_id && ids.has(b.parent_id);
  return {
    boards: boards.rows.filter((b) => !under(b) && !(b.task_id && b.task_status === "done")).map(({ parent_id: _p, task_id: _t, task_status: _s, ...b }) => {
      const its = items.rows.filter((i) => i.board_id === b.id);
      const secs = sectionsOf(its, links.rows.filter((l) => l.board_id === b.id).map((l) => ({ from: l.from_id, to: l.to_id })));
      const taskBoards = boards.rows.filter((x) => under(x) && x.parent_id === b.id && x.task_status !== "done").map((x) => ({ id: x.id, name: x.name.slice(0, 40) }));
      return { ...b, sections: secs.map((s) => ({ card: s.card, name: s.name.slice(0, 40), size: s.ids.length - 1 })), taskBoards };
    }),
    openTasks: open.rows[0].n,
    people: people.rows[0].n,
  };
}

export async function setBoardColor(accountId: string, boardId: string, color: string): Promise<boolean> {
  if (!/^#[0-9a-f]{6}$/i.test(color)) return false;
  const r = await pool().query(`update cb_boards set color = $3 where id = $2 and ${MEMBER(2)}`, [accountId, boardId, color]);
  return (r.rowCount ?? 0) > 0;
}
