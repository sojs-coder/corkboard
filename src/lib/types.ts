export type ItemKind = "note" | "card" | "photo" | "file" | "link" | "todo";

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
  /** Note text, card title + body, photo caption, file label, or a link's address (plus an optional title line). */
  text: string;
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
