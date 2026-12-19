import type { Item } from "#lib/types";

/** Where an item's pin goes, in board coordinates. */
export function pinPoint(it: Item) {
  return { x: it.x + it.w / 2, y: it.y + 13 };
}

/** A string sags under its own weight: more for longer runs. */
export function sagPath(a: { x: number; y: number }, b: { x: number; y: number }) {
  const mx = (a.x + b.x) / 2;
  const my = (a.y + b.y) / 2;
  const sag = Math.min(90, Math.hypot(b.x - a.x, b.y - a.y) * 0.08);
  return `M${a.x},${a.y} Q${mx},${my + sag * 2} ${b.x},${b.y}`;
}
