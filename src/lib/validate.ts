import { type Item, type ItemKind, type Link, NOTE_COLORS, PIN_COLORS, STRING_COLORS } from "./types";

const ID_RE = /^[A-Za-z0-9_-]{6,64}$/;
const KINDS: ItemKind[] = ["note", "card", "photo", "file", "link", "todo"];
export const MAX_TEXT = 5000;
const LIMIT = 1_000_000;

export function isId(v: unknown): v is string {
  return typeof v === "string" && ID_RE.test(v);
}

function num(v: unknown, min: number, max: number): number | undefined {
  if (typeof v !== "number" || !Number.isFinite(v)) return undefined;
  return Math.min(max, Math.max(min, v));
}

function oneOf<T extends string>(v: unknown, list: readonly T[]): T | undefined {
  return typeof v === "string" && (list as readonly string[]).includes(v) ? (v as T) : undefined;
}

function str(v: unknown, max: number): string | undefined {
  return typeof v === "string" ? v.slice(0, max) : undefined;
}

/** Fields a client may change on an existing item. Unknown fields are dropped. */
export function cleanPatch(input: unknown): Partial<Item> {
  if (!input || typeof input !== "object") return {};
  const o = input as Record<string, unknown>;
  const out: Partial<Item> = {};
  const x = num(o.x, -LIMIT, LIMIT); if (x !== undefined) out.x = x;
  const y = num(o.y, -LIMIT, LIMIT); if (y !== undefined) out.y = y;
  const w = num(o.w, 40, 2000); if (w !== undefined) out.w = w;
  const h = num(o.h, 40, 2000); if (h !== undefined) out.h = h;
  const rot = num(o.rot, -30, 30); if (rot !== undefined) out.rot = rot;
  const z = num(o.z, 0, 1e9); if (z !== undefined) out.z = Math.round(z);
  const color = oneOf(o.color, NOTE_COLORS); if (color) out.color = color;
  const pin = oneOf(o.pin, PIN_COLORS); if (pin) out.pin = pin;
  const text = str(o.text, MAX_TEXT); if (text !== undefined) out.text = text;
  return out;
}

/** A whole new item from a client. Returns null when it isn't valid. */
export function cleanNewItem(input: unknown): Item | null {
  if (!input || typeof input !== "object") return null;
  const o = input as Record<string, unknown>;
  if (!isId(o.id)) return null;
  const kind = oneOf(o.kind, KINDS);
  if (!kind) return null;
  const p = cleanPatch(o);
  if (p.x === undefined || p.y === undefined || p.w === undefined || p.h === undefined) return null;
  const item: Item = {
    id: o.id,
    kind,
    x: p.x,
    y: p.y,
    w: p.w,
    h: p.h,
    rot: p.rot ?? 0,
    z: p.z ?? 1,
    color: p.color ?? "yellow",
    pin: p.pin ?? "red",
    text: p.text ?? "",
    updatedAt: new Date().toISOString(),
  };
  if (kind === "photo" || kind === "file") {
    if (!isId(o.fileId)) return null;
    item.fileId = o.fileId;
    item.fileName = str(o.fileName, 300) ?? "file";
    item.mime = str(o.mime, 200) ?? "application/octet-stream";
  }
  return item;
}

export function cleanNewLink(input: unknown): Link | null {
  if (!input || typeof input !== "object") return null;
  const o = input as Record<string, unknown>;
  if (!isId(o.id) || !isId(o.from) || !isId(o.to) || o.from === o.to) return null;
  return { id: o.id, from: o.from, to: o.to, color: oneOf(o.color, STRING_COLORS) ?? "red" };
}
