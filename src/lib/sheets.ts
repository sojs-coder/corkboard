// Shared by client and server: the structured side of corkboard. Tasks are
// their own records; every sheet (a board, Tasks, People) has custom
// columns; values live on the record (item.f, task.fields, people fields).

export const COLUMN_TYPES = [
  "text", "long", "number", "money", "date", "check", "select", "multi",
  "contact", "phone", "email", "url", "file", "github", "relation", "rollup",
] as const;
export type ColumnType = (typeof COLUMN_TYPES)[number];

/** Where a column lives: one board's sheet, or the account's Tasks or People sheet. */
export type Scope = `board:${string}` | "tasks" | "people";

export interface Column {
  id: string;
  scope: Scope;
  name: string;
  type: ColumnType;
  /** Choices for select / multi. */
  options: string[];
  position: number;
}

/** A file value points at a file stored on a board. */
export type FileValue = { name: string; boardId?: string; fileId?: string };
export type FieldValue = string | number | boolean | string[] | FileValue | null;
export type Fields = Record<string, FieldValue>;

export const TASK_STATUSES = ["todo", "doing", "done"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

/** A GitHub issue/PR a task tracks, refreshed from GitHub. */
export interface TaskGithub {
  repo: string;
  issue?: number;
  pr?: number;
  state?: "open" | "closed" | "merged";
  draft?: boolean;
  ci?: "passing" | "failing" | "running";
  review?: string;
  url?: string;
}

/** The Google Tasks copy of a task, for two-way sync. */
export interface TaskGoogle {
  googleAccountId: string;
  listId: string;
  taskId: string;
  updated?: string;
}

export interface Task {
  id: string;
  accountId: string;
  /** Null: a loose task, only on its owner's Tasks sheet. */
  boardId: string | null;
  /** The pin it's attached to, on boardId. */
  itemId: string | null;
  title: string;
  status: TaskStatus;
  /** YYYY-MM-DD */
  due: string | null;
  hardDue: string | null;
  /** Person names (People sheet keys). */
  people: string[];
  /** Who made it: you, claude, github, google. */
  src: string;
  fields: Fields;
  github: TaskGithub | null;
  google: TaskGoogle | null;
  position: number;
  createdAt: string;
  updatedAt: string;
}

export const MAX_FIELDS = 60;
export const MAX_COLUMNS = 40;
const ID = /^[A-Za-z0-9_-]{4,64}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export const isDate = (v: unknown): v is string => typeof v === "string" && DATE.test(v) && !Number.isNaN(Date.parse(v));

function cleanValue(v: unknown): FieldValue | undefined {
  if (v === null) return null;
  if (typeof v === "string") return v.slice(0, 5000);
  if (typeof v === "number") return Number.isFinite(v) ? v : undefined;
  if (typeof v === "boolean") return v;
  if (Array.isArray(v)) return v.filter((x) => typeof x === "string").slice(0, 100).map((x) => (x as string).slice(0, 300));
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    if (typeof o.name !== "string") return undefined;
    const out: FileValue = { name: o.name.slice(0, 300) };
    if (typeof o.boardId === "string" && ID.test(o.boardId)) out.boardId = o.boardId;
    if (typeof o.fileId === "string" && ID.test(o.fileId)) out.fileId = o.fileId;
    return out;
  }
  return undefined;
}

/** Field values from a client: column-id keys, plain values. Null input or garbage gives null. */
export function cleanFields(input: unknown): Fields | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const out: Fields = {};
  for (const [k, v] of Object.entries(input as Record<string, unknown>).slice(0, MAX_FIELDS)) {
    if (!ID.test(k)) continue;
    const c = cleanValue(v);
    if (c !== undefined) out[k] = c;
  }
  return out;
}

export function cleanColumnInput(input: unknown): { name: string; type: ColumnType; options: string[] } | null {
  if (!input || typeof input !== "object") return null;
  const o = input as Record<string, unknown>;
  const name = typeof o.name === "string" ? o.name.trim().slice(0, 60) : "";
  const type = COLUMN_TYPES.find((t) => t === o.type);
  if (!name || !type) return null;
  const options = Array.isArray(o.options)
    ? [...new Set(o.options.filter((x): x is string => typeof x === "string").map((x) => x.trim().slice(0, 60)).filter(Boolean))].slice(0, 50)
    : [];
  return { name, type, options };
}

/** Connected groups of 3+ items tied by strings: each is a "chain" sheet. Deterministic order. */
export function chainsOf(itemIds: string[], links: { from: string; to: string }[]): string[][] {
  const adj = new Map<string, string[]>(itemIds.map((id) => [id, []]));
  for (const l of links) {
    adj.get(l.from)?.push(l.to);
    adj.get(l.to)?.push(l.from);
  }
  const seen = new Set<string>();
  const out: string[][] = [];
  for (const start of [...itemIds].sort()) {
    if (seen.has(start)) continue;
    const comp: string[] = [];
    const stack = [start];
    while (stack.length) {
      const n = stack.pop()!;
      if (seen.has(n)) continue;
      seen.add(n);
      comp.push(n);
      for (const m of adj.get(n) ?? []) if (!seen.has(m)) stack.push(m);
    }
    if (comp.length > 2) out.push(comp.sort());
  }
  return out;
}

/** Sidebar palette for boards. */
export const BOARD_COLORS = ["#ff825c", "#e8b04a", "#9bd14f", "#57c4b8", "#9bc7ff", "#b69cff", "#f27fb2", "#8a8a86"];
