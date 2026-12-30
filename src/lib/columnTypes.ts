/**
 * The column type registry, shared by server, page and node tests (no app
 * imports). A new type is one entry here; it only needs UI work if it wants an
 * editor that no other type has. Values are always stored as text, so changing
 * a column's type never rewrites anything.
 */
export type Op = "contains" | "equals" | "blank" | "gt" | "lt";
export type SortKind = "text" | "number" | "date" | "check" | "option";
export type Editor = "text" | "decimal" | "date" | "check" | "select" | "tags" | "lines" | "markdown" | "url";

type TypeDef = {
  label: string;
  editor: Editor;
  sort: SortKind;
  ops: Op[];
  /** Has a list of choices. */
  options?: boolean;
  /** Holds several values, stored as a JSON array. */
  many?: boolean;
  /** The text to store for what was typed, or null when it isn't this type. "" clears. */
  clean(raw: string, options: string[]): string | null;
  show(value: string): string;
};

/** The entries of a list value. Anything that isn't a JSON array is one entry. */
export function parseItems(value: string): string[] {
  if (/^\s*\[/.test(value)) {
    try {
      const v = JSON.parse(value);
      if (Array.isArray(v)) return v.filter((x) => x !== null).map(String);
    } catch { /* plain text */ }
  }
  return value ? [value] : [];
}

const same = (v: string) => v;
const textOps: Op[] = ["contains", "equals", "blank"];
const rangeOps: Op[] = ["equals", "gt", "lt", "blank"];

function number(raw: string): string | null {
  if (!raw.trim()) return "";
  const s = raw.replace(/[$,%\s]/g, "").replace(/^\+/, "");
  return /^-?(\d+(\.\d*)?|\.\d+)$/.test(s) ? s : null;
}
function store(items: string[]): string | null {
  const kept = items.map((x) => x.trim()).filter(Boolean);
  if (kept.length > 100 || kept.some((x) => x.length > 500)) return null;
  return kept.length ? JSON.stringify(kept) : "";
}

export const COLUMN_KINDS = {
  text: { label: "Text", editor: "text", sort: "text", ops: textOps, clean: same, show: same },
  number: { label: "Number", editor: "decimal", sort: "number", ops: rangeOps, clean: number, show: same },
  currency: {
    label: "Currency (USD)", editor: "decimal", sort: "number", ops: rangeOps, clean: number,
    show(value) {
      const n = number(value);
      if (!n) return value;
      return Number(n).toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: Math.abs(Number(n)) < 1 ? 6 : 2 });
    },
  },
  date: {
    label: "Date", editor: "date", sort: "date", ops: rangeOps, show: same,
    clean(raw) {
      const s = raw.trim();
      if (!s) return "";
      const d = /^\d{4}-\d{2}-\d{2}/.exec(s)?.[0];
      const t = d ? new Date(`${d}T00:00:00Z`) : null;
      return t && !Number.isNaN(t.getTime()) && t.toISOString().startsWith(d!) ? d! : null;
    },
  },
  select: {
    label: "Select", editor: "select", sort: "option", ops: ["equals", "blank"], options: true, show: same,
    clean: (raw, options) => (!raw || !options.length || options.includes(raw) ? raw : null),
  },
  multi: {
    label: "Multi-select tags", editor: "tags", sort: "text", ops: ["equals", "contains", "blank"], options: true, many: true,
    clean: (raw) => store([...new Set((/^\s*\[/.test(raw) ? parseItems(raw) : raw.split(",")).map((x) => x.trim()))]),
    show: (value) => parseItems(value).join(", "),
  },
  list: {
    label: "List", editor: "lines", sort: "text", ops: ["contains", "equals", "blank"], many: true,
    clean: (raw) => store(/^\s*\[/.test(raw) ? parseItems(raw) : raw.split("\n")),
    show: (value) => parseItems(value).join(", "),
  },
  markdown: { label: "Markdown", editor: "markdown", sort: "text", ops: textOps, clean: same, show: same },
  checkbox: {
    label: "Checkbox", editor: "check", sort: "check", ops: ["equals", "blank"],
    clean: (raw) => (/^(true|yes|1)$/i.test(raw.trim()) ? "true" : /^(false|no|0)?$/i.test(raw.trim()) ? "" : null),
    show: (value) => (value === "true" ? "Yes" : value),
  },
  url: {
    label: "Link", editor: "url", sort: "text", ops: textOps, show: same,
    clean(raw) {
      const s = raw.trim();
      if (!s || /^(https?:\/\/|mailto:)\S+$/i.test(s)) return s;
      return /^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(s) ? `https://${s}` : null;
    },
  },
} satisfies Record<string, TypeDef> as Record<"text" | "number" | "currency" | "date" | "select" | "multi" | "list" | "markdown" | "checkbox" | "url", TypeDef>;

export type Kind = keyof typeof COLUMN_KINDS;
export const KIND_IDS = Object.keys(COLUMN_KINDS) as Kind[];

export const OP_LABELS: Record<SortKind, Partial<Record<Op, string>>> & { text: Record<Op, string> } = {
  text: { contains: "contains", equals: "equals", blank: "is blank", gt: "is over", lt: "is under" },
  number: { gt: "is over", lt: "is under" },
  date: { equals: "is", gt: "is after", lt: "is before" },
  check: { equals: "is checked", blank: "is unchecked" },
  option: { equals: "is" },
};
export const SORT_LABELS: Record<SortKind, [string, string]> = {
  text: ["A to Z", "Z to A"], number: ["Low to high", "High to low"], date: ["Oldest first", "Newest first"],
  check: ["Unchecked first", "Checked first"], option: ["First option first", "Last option first"],
};

// What the built-in tables' columns are, unless someone picks otherwise.
const BUILT_IN: Record<string, { type: Kind; options?: string[] }> = {
  "tasks.status": { type: "select", options: ["todo", "doing", "done"] },
  "tasks.due": { type: "date" }, "tasks.hard_due": { type: "date" }, "tasks.notes": { type: "markdown" }, "tasks.people": { type: "list" },
  "people.notes": { type: "markdown" }, "people.website": { type: "url" },
  "items.original_text": { type: "markdown" }, "quick_notes.note": { type: "markdown" },
};
// The older sheets' column types, for columns imported from them.
const IMPORTED: Record<string, Kind> = {
  long: "markdown", number: "number", money: "currency", date: "date", check: "checkbox",
  select: "select", multi: "multi", url: "url", relation: "list",
};

export function resolveType(c: { table: string; column: string; type?: string | null; options?: string[] | null; legacy?: string | null; choices?: unknown }): { type: Kind; options: string[] } {
  if (c.type && Object.hasOwn(COLUMN_KINDS, c.type)) return { type: c.type as Kind, options: c.options ?? [] };
  if (c.legacy) return { type: IMPORTED[c.legacy] ?? "text", options: Array.isArray(c.choices) ? c.choices.map(String) : [] };
  const b = BUILT_IN[`${c.table}.${c.column}`];
  return { type: b?.type ?? "text", options: b?.options ?? [] };
}
