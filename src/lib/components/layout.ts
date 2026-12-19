import type { Item, Link } from "#lib/types";

type Box = Pick<Item, "id" | "x" | "y" | "w" | "h">;

/**
 * A graph layout for the board: strings pull their ends together, every pair
 * of items pushes apart, and each item is pulled toward the middle in
 * proportion to its string count, so the most-tied items end up central and
 * loose ones drift to the edge. Deterministic: the same board gives the same
 * layout. Returns new top-left positions, centred on where the board was.
 *
 * ponytail: O(n² × steps), fine for a few hundred items; a quadtree
 * (Barnes-Hut) would be needed for thousands.
 */
export function autoLayout(items: Box[], links: Pick<Link, "from" | "to">[], steps = 300): Record<string, { x: number; y: number }> {
  if (items.length === 0) return {};
  const index = new Map(items.map((it, i) => [it.id, i]));
  const edges = links
    .map((l) => [index.get(l.from), index.get(l.to)] as const)
    .filter((e): e is readonly [number, number] => e[0] !== undefined && e[1] !== undefined && e[0] !== e[1]);
  const degree = items.map(() => 0);
  for (const [a, b] of edges) degree[a]++, degree[b]++;
  const maxDegree = Math.max(1, ...degree);
  const size = items.map((it) => Math.hypot(it.w, it.h) / 2);
  const gap = 40;

  // Start on a spiral, most-tied first, so hubs begin near the middle.
  const order = items.map((_, i) => i).sort((a, b) => degree[b] - degree[a] || (items[a].id < items[b].id ? -1 : 1));
  const px = new Float64Array(items.length);
  const py = new Float64Array(items.length);
  order.forEach((i, k) => {
    const r = 140 * Math.sqrt(k);
    const t = k * 2.39996; // golden angle
    px[i] = r * Math.cos(t);
    py[i] = r * Math.sin(t);
  });

  for (let step = 0; step < steps; step++) {
    const cool = 1 - step / steps;
    const fx = new Float64Array(items.length);
    const fy = new Float64Array(items.length);
    // Every pair repels, hardest when their boxes would touch.
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        let dx = px[i] - px[j];
        let dy = py[i] - py[j];
        let d = Math.hypot(dx, dy);
        if (d < 0.01) (dx = 1), (dy = 0), (d = 1);
        const want = size[i] + size[j] + gap;
        const f = (want * want) / d / 8 + (d < want ? (want - d) * 2 : 0);
        fx[i] += (dx / d) * f;
        fy[i] += (dy / d) * f;
        fx[j] -= (dx / d) * f;
        fy[j] -= (dy / d) * f;
      }
    }
    // Strings pull like springs toward a comfortable length.
    for (const [a, b] of edges) {
      const dx = px[b] - px[a];
      const dy = py[b] - py[a];
      const d = Math.hypot(dx, dy) || 1;
      const rest = size[a] + size[b] + gap * 2;
      const f = (d - rest) * 0.6;
      fx[a] += (dx / d) * f;
      fy[a] += (dy / d) * f;
      fx[b] -= (dx / d) * f;
      fy[b] -= (dy / d) * f;
    }
    // Gravity toward the middle, stronger for busier items.
    for (let i = 0; i < items.length; i++) {
      const g = 0.06 + 0.25 * (degree[i] / maxDegree);
      fx[i] -= px[i] * g;
      fy[i] -= py[i] * g;
      const f = Math.hypot(fx[i], fy[i]);
      const limit = 60 * cool + 2;
      const k = f > limit ? limit / f : 1;
      px[i] += fx[i] * k;
      py[i] += fy[i] * k;
    }
  }

  // Centre the result where the board already was, as rounded top-left corners.
  const cx = items.reduce((s, it) => s + it.x + it.w / 2, 0) / items.length;
  const cy = items.reduce((s, it) => s + it.y + it.h / 2, 0) / items.length;
  const mx = px.reduce((s, v) => s + v, 0) / items.length;
  const my = py.reduce((s, v) => s + v, 0) / items.length;
  const out: Record<string, { x: number; y: number }> = {};
  items.forEach((it, i) => {
    out[it.id] = { x: Math.round(cx + px[i] - mx - it.w / 2), y: Math.round(cy + py[i] - my - it.h / 2) };
  });
  return out;
}
