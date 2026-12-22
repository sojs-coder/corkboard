export type ItemKind = "note" | "card" | "photo" | "file" | "link" | "todo" | "contact" | "sessions";

export const CONTACT_FIELDS = [
  ["email", "Email", 500],
  ["phone", "Phone", 80],
  ["company", "Company", 120],
  ["role", "Role", 120],
  ["website", "Website", 300],
] as const;
export const MAX_CONTACT_FIELDS = 20;

export type Contact = Record<(typeof CONTACT_FIELDS)[number][0], string> & {
  description: string;
  custom: { label: string; value: string }[];
};

export const NOTE_COLORS = ["yellow", "pink", "blue", "green", "white", "orange"] as const;
export type NoteColor = (typeof NOTE_COLORS)[number];

export const PIN_COLORS = ["red", "blue", "green", "yellow", "white", "black"] as const;
export type PinColor = (typeof PIN_COLORS)[number];

export const STRING_COLORS = ["red", "blue", "black", "green"] as const;
export type StringColor = (typeof STRING_COLORS)[number];

export interface Item {
  id: string;
  kind: ItemKind;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Rotation in degrees, around the pin. */
  rot: number;
  /** Stacking order; higher draws on top. */
  z: number;
  color: NoteColor;
  pin: PinColor;
  /** The item's text or title. For a contact this is their name. */
  text: string;
  contact?: Contact;
  /** Custom column values (column id → value), shown on the board's sheet and the pin. */
  f?: import("./sheets").Fields;
  /** A synced GitHub issue or PR that has since closed. */
  closed?: boolean;
  /** "x,y" where the GitHub sync last put this pin; once it's elsewhere, someone moved it and the sync leaves it there. */
  slot?: string;
  fileId?: string;
  fileName?: string;
  mime?: string;
  updatedAt: string;
}

export interface Link {
  id: string;
  from: string;
  to: string;
  color: StringColor;
}

export interface FileMeta {
  id: string;
  name: string;
  mime: string;
  size: number;
  createdAt: string;
}

export interface Board {
  items: Item[];
  links: Link[];
}
