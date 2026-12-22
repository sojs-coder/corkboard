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
  /** Hash of the GitHub description last copied into notes: notes that no longer match were edited here and are left alone. */
  bodyHash?: string;
  /** Pins the sync put in each account's "Linked PRs" column, so links added or removed by hand stay that way. */
  links?: Record<string, string[]>;
  /** The sync saw this close and finished the task. Set once, so a task reopened here by hand stays open. */
  closed?: boolean;
}

/** The Google Tasks copy of a task, for two-way sync. */
export interface TaskGoogle {
  googleAccountId: string;
  listId: string;
  taskId: string;
  updated?: string;
}

/**
 * A file or link on a task. Files live on a board (boardId + fileId); links have a url.
 * from "google" marks links Google Tasks attached (the email, Doc or Chat message a task
 * came from): Google's API makes those read-only, so sync replaces them and never pushes them.
 */
export interface TaskAttachment {
  name: string;
  url?: string;
  boardId?: string;
  fileId?: string;
  from?: "google";
}

export const MAX_NOTES = 8192; // Google Tasks' limit on notes

const SAFE_URL = /^(https?:|mailto:)/i;
/** Attachments from a client: each needs a name and either a safe url or a board file. Null if not a list. */
export function cleanAttachments(v: unknown): TaskAttachment[] | null {
  if (!Array.isArray(v)) return null;
  const out: TaskAttachment[] = [];
  for (const a of v.slice(0, 50) as Record<string, unknown>[]) {
    if (!a || typeof a.name !== "string" || !a.name.trim()) continue;
    const x: TaskAttachment = { name: a.name.trim().slice(0, 300) };
    if (typeof a.url === "string" && SAFE_URL.test(a.url) && a.url.length <= 2000) x.url = a.url;
    if (typeof a.boardId === "string" && ID.test(a.boardId) && typeof a.fileId === "string" && ID.test(a.fileId)) {
      x.boardId = a.boardId;
      x.fileId = a.fileId;
    }
    if (a.from === "google") x.from = "google";
    if (x.url || x.fileId) out.push(x);
  }
  return out;
}

export interface Task {
  id: string;
  accountId: string;
  /** Null: a loose task, only on its owner's Tasks sheet. */
  boardId: string | null;
  /** The pin it's attached to, on boardId. */
  itemId: string | null;
  title: string;
  /** The description; syncs with Google Tasks' notes. */
  notes: string;
  attachments: TaskAttachment[];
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

export type Section = { card: string; name: string; description: string; ids: string[] };

/**
 * A board's sections, each governed by a card: the card's first line names it, the rest describes it,
 * and it holds everything tied to the card by string, directly or through other non-card items.
 * Another card is a boundary (it heads its own section). An item reachable from several cards
 * belongs to the nearest (by strings; ties go to all of them). Cards with nothing tied are left out.
 * Ordered top to bottom, then left to right, as they sit on the cork.
 */
export function sectionsOf(
  items: { id: string; kind: string; text: string; x?: number; y?: number }[],
  links: { from: string; to: string }[],
): Section[] {
  const byId = new Map(items.map((i) => [i.id, i]));
  const adj = new Map<string, string[]>(items.map((i) => [i.id, []]));
  for (const l of links) {
    adj.get(l.from)?.push(l.to);
    adj.get(l.to)?.push(l.from);
  }
  const cards = items.filter((i) => i.kind === "card").sort((p, q) => (p.y ?? 0) - (q.y ?? 0) || (p.x ?? 0) - (q.x ?? 0) || (p.id < q.id ? -1 : 1));
  // Distance from each card to every item it reaches (breadth-first, not passing through other cards).
  const dist = cards.map((c) => {
    const d = new Map([[c.id, 0]]);
    const queue = [c.id];
    for (let i = 0; i < queue.length; i++) {
      for (const m of adj.get(queue[i]) ?? []) {
        if (d.has(m) || byId.get(m)?.kind === "card") continue;
        d.set(m, d.get(queue[i])! + 1);
        queue.push(m);
      }
    }
    return d;
  });
  const nearest = new Map<string, number>();
  for (const d of dist) for (const [id, n] of d) if (n > 0) nearest.set(id, Math.min(n, nearest.get(id) ?? Infinity));
  const out: Section[] = [];
  cards.forEach((c, k) => {
    const ids = [c.id, ...[...dist[k]].filter(([id, n]) => n > 0 && n === nearest.get(id)).map(([id]) => id)];
    if (ids.length < 2) return;
    const [first, ...rest] = c.text.split("\n");
    out.push({ card: c.id, name: first.trim().slice(0, 60) || "Untitled card", description: rest.join("\n").trim(), ids });
  });
  return out;
}

/** Sidebar palette for boards. */
export const BOARD_COLORS = ["#ff825c", "#e8b04a", "#9bd14f", "#57c4b8", "#9bc7ff", "#b69cff", "#f27fb2", "#8a8a86"];
