import { MAX_CONTACT_FIELDS, type Contact } from "./types";
import { MAX_TEXT } from "./validate";

/** Contacts with the same name are the same person: case and spacing don't count. */
export const contactKey = (name: string) => name.trim().replace(/\s+/g, " ").toLowerCase();

export const emptyContact = (): Contact => ({
  email: "", phone: "", company: "", role: "", website: "", description: "", custom: [],
});

/**
 * One person's details from several copies, first copy winning: each field
 * takes the first non-empty value, description lines are combined without
 * repeats, and custom fields are combined by label.
 */
export function mergeContacts(copies: (Contact | undefined)[]): Contact {
  const out = emptyContact();
  const lines: string[] = [];
  const seenLines = new Set<string>();
  const seenLabels = new Set<string>();
  for (const c of copies) {
    if (!c) continue;
    for (const k of ["email", "phone", "company", "role", "website"] as const) if (!out[k] && c[k]?.trim()) out[k] = c[k];
    for (const line of (c.description ?? "").split("\n")) {
      const k = line.trim().toLowerCase();
      if (k && !seenLines.has(k)) seenLines.add(k), lines.push(line.trimEnd());
    }
    for (const f of c.custom ?? []) {
      const k = f.label.trim().toLowerCase();
      if (k && !seenLabels.has(k) && out.custom.length < MAX_CONTACT_FIELDS) seenLabels.add(k), out.custom.push({ ...f });
    }
  }
  out.description = lines.join("\n").slice(0, MAX_TEXT);
  return out;
}
