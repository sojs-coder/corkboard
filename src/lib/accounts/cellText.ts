/** Stored JSON (lists, links, files) as words a person can read. No app imports: the page and node tests use it too. */
export function parseStructured(value: string): unknown[] | Record<string, unknown> | null {
  if (!/^\s*[[{]/.test(value)) return null;
  try {
    const v = JSON.parse(value);
    return v && typeof v === "object" ? v : null;
  } catch {
    return null;
  }
}

const ID = /^[0-9a-f]{8}-[0-9a-f-]{27}$/i;

/** One line for a cell. `names` turns linked ids into the linked card's first line. */
export function structuredText(v: unknown, names: Map<string, string>): string {
  if (Array.isArray(v)) {
    const unknown = v.filter((x) => typeof x === "string" && ID.test(x) && !names.has(x)).length;
    const known = v.filter((x) => !(typeof x === "string" && ID.test(x) && !names.has(x))).map((x) => structuredText(x, names)).filter(Boolean);
    if (unknown) known.push(`${unknown} ${unknown === 1 ? "link" : "links"}`);
    return known.join(", ");
  }
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    if (typeof o.name === "string") return o.name;
    return Object.entries(o).filter(([, x]) => x !== null && x !== "").map(([k, x]) => `${k}: ${structuredText(x, names)}`).join(", ");
  }
  return typeof v === "string" ? names.get(v) ?? v : v == null ? "" : String(v);
}

/** A stored record as indented "field: value" lines. */
export function recordText(v: unknown, indent = ""): string {
  if (!v || typeof v !== "object") return `${indent}${v ?? ""}`;
  const lines: string[] = [];
  for (const [k, x] of Array.isArray(v) ? v.map((x, i) => [String(i + 1), x] as const) : Object.entries(v)) {
    if (x === null || x === "" || (typeof x === "object" && !Object.keys(x).length)) continue;
    if (typeof x === "object") lines.push(`${indent}${k}:`, recordText(x, `${indent}  `));
    else lines.push(`${indent}${k}: ${String(x).replace(/\n/g, `\n${indent}  `)}`);
  }
  return lines.join("\n");
}
