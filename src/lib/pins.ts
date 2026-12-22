import type { Task } from "./sheets";
import type { Item, Link } from "./types";

/** A closed GitHub pin nobody tied to anything: listed in the sheet, off the cork. */
export function offCork(items: Item[], links: Pick<Link, "from" | "to">[]): Set<string> {
  const tied = new Set(links.flatMap((l) => [l.from, l.to]));
  return new Set(items.filter((i) => i.closed && !tied.has(i.id)).map((i) => i.id));
}

const COL = 280, ROW = 220, GAP = 80;
const at = (x: number, y: number) => `${x},${y}`;
export const slotAt = at;

/**
 * Where the GitHub sync's pins go: one block under everything else, in the
 * order given. Only pins still where the sync left them move; one that was
 * dragged stays put. Older syncs left a single long row with no slot saved,
 * so 5 or more pins at exactly one height count as the sync's too, and other
 * things stranded along that row are pulled back to its start.
 * Returns only what has to change.
 */
export function layoutPins(items: Item[], links: Pick<Link, "from" | "to">[], github: Item[]): Map<string, { x: number; y: number; slot?: string }> {
  const out = new Map<string, { x: number; y: number; slot?: string }>();
  const off = offCork(items, links);
  const isGh = new Set(github.map((i) => i.id));

  const heights = new Map<number, Item[]>();
  for (const i of github) if (!i.slot) heights.set(i.y, [...(heights.get(i.y) ?? []), i]);
  const lines = [...heights].filter(([, l]) => l.length >= 5);
  const lineY = new Set(lines.map(([y]) => y));

  const block = github.filter((i) => !off.has(i.id) && (i.slot ? i.slot === at(i.x, i.y) : lineY.has(i.y)));
  const inBlock = new Set(block.map((i) => i.id));
  const rest = items.filter((i) => !off.has(i.id) && !inBlock.has(i.id)).map((i) => ({ ...i }));

  for (const [y, line] of lines) {
    const start = Math.min(...line.map((i) => i.x));
    const stranded = rest.filter((i) => !isGh.has(i.id) && i.y === y && i.x > start).sort((a, b) => a.x - b.x);
    const placed = rest.filter((i) => !stranded.includes(i));
    let x = start;
    for (const i of stranded) {
      while (x < i.x && placed.some((p) => x < p.x + p.w + 10 && x + i.w + 10 > p.x && y < p.y + p.h + 10 && y + i.h + 10 > p.y)) x += 40;
      if (x < i.x) {
        i.x = x;
        out.set(i.id, { x, y });
      }
      placed.push(i);
      x = i.x + i.w + 40;
    }
  }

  const left = rest.length ? Math.min(...rest.map((i) => i.x)) : 0;
  const top = rest.length ? Math.max(...rest.map((i) => i.y + i.h)) + GAP : 0;
  const cols = Math.max(6, Math.ceil(Math.sqrt(block.length)));
  block.forEach((i, n) => {
    const x = Math.round(left + (n % cols) * COL), y = Math.round(top + Math.floor(n / cols) * ROW);
    if (i.x !== x || i.y !== y || i.slot !== at(x, y)) out.set(i.id, { x, y, slot: at(x, y) });
  });
  return out;
}

/**
 * What a task does when its issue or PR closes or reopens on GitHub: closing
 * finishes it, reopening undoes only what closing did. Null: nothing.
 */
export function followGithub(t: Pick<Task, "status" | "github">, closed: boolean): Pick<Task, "status" | "github"> | null {
  const g = t.github;
  if (!g || !!g.closed === closed) return null;
  // With both an issue and a PR, the issue decides and `state` describes the PR.
  const state = g.issue && g.pr ? g.state : closed ? "closed" : "open";
  return { status: closed ? "done" : t.status === "done" ? "todo" : t.status, github: { ...g, state, closed } };
}

// Self-check: PINS_SELFCHECK=1 node src/lib/pins.ts
if (typeof process !== "undefined" && process.env?.PINS_SELFCHECK) {
  const ok = (v: unknown, what: string) => { if (!v) throw new Error(what); };
  const mk = (id: string, x: number, y: number, more: Partial<Item> = {}) => ({ id, kind: "link", x, y, w: 240, h: 110, text: id, ...more }) as Item;
  const gh = Array.from({ length: 256 }, (_, n) => mk(`g${n}`, 1000 + n * 320, 0, { closed: n >= 40 }));
  const items = [mk("note", 0, 0), mk("under", 1000, 300), mk("david", 1000 + 256 * 320, 0), ...gh];
  const links = [{ from: "note", to: "g50" }];
  ok(offCork(items, links).size === 215 && !offCork(items, links).has("g50"), "closed and untied goes off the cork");
  const apply = () => { for (const [id, p] of layoutPins(items, links, gh)) Object.assign(items.find((i) => i.id === id)!, p); };
  apply();
  const seen = items.filter((i) => !offCork(items, links).has(i.id));
  ok(Math.max(...seen.map((i) => i.x + i.w)) < 2500, "nothing left far away");
  ok(items[2].x === 1000, "stranded contact pulled back");
  for (const a of seen) for (const b of seen) ok(a === b || a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y, `${a.id} overlaps ${b.id}`);
  ok(layoutPins(items, links, gh).size === 0, "a second run changes nothing");
  gh[3].x += 7;
  const p = { x: gh[3].x, y: gh[3].y };
  apply();
  ok(gh[3].x === p.x && gh[3].y === p.y, "a dragged pin stays");
  const pr = { status: "todo" as const, github: { repo: "a/b", pr: 1, state: "open" as const } };
  const shut = followGithub(pr, true)!;
  ok(followGithub(pr, false) === null && shut.status === "done" && shut.github!.state === "closed", "closing finishes the task");
  ok(followGithub({ ...shut, status: "todo" }, true) === null, "reopened by hand stays open");
  ok(followGithub(shut, false)!.status === "todo", "reopened on GitHub comes back");
  ok(followGithub({ status: "done", github: pr.github }, false) === null, "finished by hand stays done");
  console.log("pins self-check ok");
}
