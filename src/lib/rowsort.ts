import type { Column, FieldValue, FileValue } from "#lib/sheets";

export type SortKey = string | number | null;

/** A cell's value as text, for search. */
export function fieldText(v: FieldValue | undefined): string {
  if (v == null || v === false) return "";
  if (Array.isArray(v)) return v.join(" ");
  if (typeof v === "object") return (v as FileValue).name;
  return String(v);
}

/** A cell's value as something to sort by. Empty is null and always sorts last. */
export function fieldKey(c: Column, v: FieldValue | undefined): SortKey {
  if (v == null || v === "" || (Array.isArray(v) && !v.length)) return null;
  switch (c.type) {
    case "number":
    case "money": {
      const n = Number(String(v).replace(/[^0-9.-]/g, ""));
      return Number.isFinite(n) ? n : null;
    }
    case "check": return v ? 1 : 0;
    case "relation": return (v as string[]).length;
    case "select": {
      const i = c.options.indexOf(String(v));
      return i < 0 ? String(v).toLowerCase() : i;
    }
    default: return fieldText(v).toLowerCase();
  }
}

function cmp(a: SortKey, b: SortKey): number {
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(a).localeCompare(String(b), undefined, { numeric: true });
}

/** Rows sorted by key in dir; empties last either way. Stable. */
export function sortRows<T>(rows: T[], key: (r: T) => SortKey, dir: 1 | -1): T[] {
  return rows
    .map((r, i) => ({ r, i, k: key(r) }))
    .sort((a, b) => (a.k == null ? (b.k == null ? a.i - b.i : 1) : b.k == null ? -1 : dir * cmp(a.k, b.k) || a.i - b.i))
    .map((x) => x.r);
}

/** Every search word appears somewhere in the text. */
export function matches(q: string, text: string): boolean {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = text.toLowerCase();
  return words.every((w) => hay.includes(w));
}

