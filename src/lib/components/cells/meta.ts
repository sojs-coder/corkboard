import type { Column, ColumnType, FieldValue, FileValue, Task } from "#lib/sheets";
import type { Item } from "#lib/types";
import { linkParts } from "../text";

/** How each column type looks in the "+ column" picker. */
export const TYPES: Record<ColumnType, { label: string; icon: string; group: string; hint: string }> = {
  text: { label: "Text", icon: "T", group: "Basics", hint: "A short line" },
  long: { label: "Long text", icon: "¶", group: "Basics", hint: "Notes and paragraphs" },
  number: { label: "Number", icon: "#", group: "Basics", hint: "Counts, scores" },
  money: { label: "Money", icon: "$", group: "Basics", hint: "Amounts" },
  date: { label: "Date", icon: "◷", group: "Basics", hint: "A day" },
  check: { label: "Checkbox", icon: "☑", group: "Basics", hint: "Yes or no" },
  select: { label: "Choice", icon: "◉", group: "Basics", hint: "One from a list" },
  multi: { label: "Tags", icon: "⌗", group: "Basics", hint: "Several from a list" },
  contact: { label: "Contact", icon: "☺", group: "People", hint: "Someone on the People sheet" },
  phone: { label: "Phone", icon: "☎", group: "People", hint: "Tap to call or text" },
  email: { label: "Email", icon: "@", group: "People", hint: "Tap to write" },
  url: { label: "Web link", icon: "↗", group: "Things", hint: "A page, shown with its site" },
  file: { label: "File", icon: "⎙", group: "Things", hint: "An uploaded file" },
  github: { label: "GitHub", icon: "⎇", group: "Things", hint: "owner/repo#123" },
  relation: { label: "Linked rows", icon: "⌁", group: "Connections", hint: "Ties rows together; draws a string on the board" },
  rollup: { label: "Progress", icon: "▰", group: "Connections", hint: "Share of tasks done across linked rows" },
};
export const TYPE_GROUPS = ["Basics", "People", "Things", "Connections"];

/** Colors for "Linked rows" strings on the board, one per relation column. */
export const REL_COLORS = ["#2f6fdb", "#1d9a6c", "#8a4fd8", "#d07a12"];

/** A pinned item as other sheets see it. */
export type ItemRef = { id: string; boardId: string; kind: string; label: string };

/** What a cell needs from the page around it. */
export interface CellCtx {
  people: string[];
  boards: { id: string; name: string }[];
  items: ItemRef[];
  /** Progress for a record, for rollup columns. */
  rollup?: (recId: string) => number | null;
  /** The board an upload is stored on. */
  uploadBoard?: string | null;
}

/** A one-line name for an item. */
export function itemLabel(it: Pick<Item, "kind" | "text"> & { fileName?: string }): string {
  if (it.kind === "link") {
    const l = linkParts(it.text);
    return l.title || l.host || "Link";
  }
  const first = it.text.split("\n", 1)[0].replace(/\*\*/g, "").trim();
  return first || it.fileName || it.kind;
}

export const short = (s: string, n = 22) => (s.length > n ? s.slice(0, n) + "…" : s);
export const fmtDate = (d: string) =>
  d ? new Date(d + "T12:00").toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "";
export const fileHref = (v: FileValue) =>
  v.boardId && v.fileId ? `/api/v2/boards/${encodeURIComponent(v.boardId)}/files/${encodeURIComponent(v.fileId)}` : null;
export const ghHref = (v: string) => {
  const m = /^([\w.-]+\/[\w.-]+)#(\d+)$/.exec(v.trim());
  return m ? `https://github.com/${m[1]}/issues/${m[2]}` : null;
};

/** Share of tasks done; doing counts as half. Null with no tasks. */
export function progress(tasks: Pick<Task, "status">[]): number | null {
  if (!tasks.length) return null;
  const score = tasks.reduce((n, t) => n + (t.status === "done" ? 1 : t.status === "doing" ? 0.5 : 0), 0);
  return Math.round((100 * score) / tasks.length);
}

/** Rows linked to a record by relation columns, either way round. */
export function linkedIds(
  recId: string,
  own: Record<string, FieldValue> | undefined,
  relCols: Column[],
  others: { id: string; f?: Record<string, FieldValue> }[],
): Set<string> {
  const out = new Set<string>();
  for (const c of relCols) {
    const v = own?.[c.id];
    if (Array.isArray(v)) v.forEach((id) => out.add(id));
  }
  for (const o of others)
    for (const c of relCols) {
      const v = o.f?.[c.id];
      if (Array.isArray(v) && v.includes(recId)) out.add(o.id);
    }
  return out;
}

const empty = (v: FieldValue | undefined) => v == null || v === "" || (Array.isArray(v) && !v.length);

/** The short form of a value, for a pin's tag. Empty string hides it. */
export function pinVal(c: Column, v: FieldValue | undefined, pct: number | null = null): string {
  if (c.type === "rollup") return pct == null ? "" : `${pct}%`;
  if (empty(v) || v === false) return "";
  switch (c.type) {
    case "date": return fmtDate(String(v));
    case "check": return "✓";
    case "multi": return (v as string[]).join(", ");
    case "relation": return `⌁ ${(v as string[]).length}`;
    case "file": return (v as FileValue).name;
    case "github": return "#" + (String(v).split("#")[1] ?? v);
    case "contact": return String(v).split(" ")[0];
    case "money": return "$" + v;
    case "url": return String(v).replace(/^https?:\/\/(www\.)?/, "").split("/")[0];
    default: return short(String(v), 28);
  }
}
