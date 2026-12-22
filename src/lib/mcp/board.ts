import { createHash } from "crypto";
import { type Board, type Contact, type Item, type Link, NOTE_COLORS, type NoteColor, PIN_COLORS, type PinColor } from "../types";
import { MAX_TEXT } from "../validate";
import { offCork } from "../pins";
import { linkParts, todoParts } from "../components/text";

/**
 * Pure board logic for the MCP tools: search, read, the string graph and
 * placement of new items. Nothing here touches storage; the tools load the
 * board through BoardStore and save through it with the app's validators.
 */

export const SEARCH_MAX = 50;
export const GRAPH_MAX_HOPS = 6;
export const GRAPH_MAX_ITEMS = 200;
export const GRAPH_MAX_EDGES = 500;
export const ITEM_MAX_STRINGS = 200;
export const TODO_MAX_TASKS = 100;
/** Most tasks of one to-do listed in a search hit; get_item lists them all. */
export const SEARCH_MAX_TASKS = 20;
const SNIPPET = 160;

/** The app's own split: a card's first line is its title, the rest its body. */
export function splitText(text: string): { title: string; body: string } {
  const [first = "", ...rest] = text.split("\n");
  return { title: first.replace(/\*\*/g, ""), body: rest.join("\n") };
}

/** A one-line label for listings. Cards use their title; others their first line. */
export function label(item: Item): string {
  if (item.kind === "link") {
    const { url, title, host } = linkParts(item.text);
    if (url) return title || host || url;
  }
  const line = splitText(item.text).title.trim();
  if (line) return line.length > 120 ? `${line.slice(0, 119)}…` : line;
  if (item.fileName) return item.fileName;
  return item.kind === "card" ? "Untitled" : "";
}

/** Fields an item can be found by. "label" is the caption on a photo or file. */
function fields(item: Item): { field: string; value: string }[] {
  const { title, body } = splitText(item.text);
  const out: { field: string; value: string }[] = [];
  if (item.kind === "photo" || item.kind === "file") {
    out.push({ field: "label", value: item.text });
  } else if (item.kind === "todo") {
    const { title, tasks } = todoParts(item.text);
    out.push({ field: "title", value: title });
    out.push({ field: "tasks", value: tasks.map((t) => t.text).join("\n") });
  } else if (item.kind === "link") {
    const { url, title } = linkParts(item.text);
    out.push({ field: "title", value: url ? title : item.text });
    if (url) out.push({ field: "url", value: url });
  } else if (item.kind === "contact") {
    out.push({ field: "title", value: item.text });
    const c = item.contact;
    if (c) {
      for (const key of ["role", "company", "email", "phone", "website", "description"] as const) {
        if (c[key]) out.push({ field: key, value: c[key] });
      }
      for (const f of c.custom) out.push({ field: "custom", value: `${f.label}: ${f.value}` });
    }
  } else {
    out.push({ field: "title", value: title });
    out.push({ field: "body", value: body });
  }
  if (item.fileName) out.push({ field: "fileName", value: item.fileName });
  return out;
}

function snippet(text: string, term: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const at = flat.toLowerCase().indexOf(term);
  if (flat.length <= SNIPPET) return flat;
  const start = Math.max(0, Math.min(at - 40, flat.length - SNIPPET));
  return `${start > 0 ? "…" : ""}${flat.slice(start, start + SNIPPET)}${start + SNIPPET < flat.length ? "…" : ""}`;
}

export interface SearchHit {
  id: string;
  kind: Item["kind"];
  label: string;
  matchedFields: string[];
  snippet: string;
  fileName?: string;
  mime?: string;
  /** For a link: its web address. */
  url?: string;
  /** For a to-do: done/total counts and its first tasks with their done state. */
  todo?: TodoSummary;
  /** For a contact: role and company, when set. */
  contact?: { role?: string; company?: string };
  strings: number;
  updatedAt: string;
}

export interface TodoTask {
  /** The task's line number in the stored text; pass it to check_todo_task. */
  line: number;
  text: string;
  done: boolean;
}

export interface TodoSummary {
  title: string;
  done: number;
  total: number;
  tasks: TodoTask[];
  tasksTruncated: boolean;
}

/** A to-do's title and tasks as the app shows them, at most `max` tasks listed. */
export function todoSummary(item: Item, max: number): TodoSummary {
  const { title, tasks } = todoParts(item.text);
  return {
    title,
    done: tasks.filter((t) => t.done).length,
    total: tasks.length,
    tasks: tasks.slice(0, max),
    tasksTruncated: tasks.length > max,
  };
}

/** Extra fields that only some kinds have: a link's address, a to-do's tasks. */
function kindExtras(item: Item, maxTasks: number): { url?: string; todo?: TodoSummary } {
  if (item.kind === "contact") return {};
  if (item.kind === "link") {
    const { url } = linkParts(item.text);
    return url ? { url } : {};
  }
  if (item.kind === "todo") return { todo: todoSummary(item, maxTasks) };
  return {};
}

/**
 * Case-insensitive search. Every word of the query must appear somewhere in
 * the item (title, body, label or file name). Title and label matches rank
 * first, then the most recently changed.
 */
export function search(
  board: Board,
  query: string,
  opts: { kinds?: Item["kind"][]; limit: number; offset?: number },
): { total: number; hits: SearchHit[] } {
  // A blank query matches everything: browsing the whole board.
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const degree = new Map<string, number>();
  for (const l of board.links) {
    degree.set(l.from, (degree.get(l.from) ?? 0) + 1);
    degree.set(l.to, (degree.get(l.to) ?? 0) + 1);
  }
  const scored: { hit: SearchHit; rank: number }[] = [];
  for (const item of board.items) {
    if (opts.kinds?.length && !opts.kinds.includes(item.kind)) continue;
    const fs = fields(item);
    const lower = fs.map((f) => f.value.toLowerCase());
    if (!terms.every((t) => lower.some((v) => v.includes(t)))) continue;
    const matched = fs.filter((_, i) => terms.some((t) => lower[i].includes(t)));
    const first = matched.find((f) => f.field !== "fileName") ?? matched[0] ?? fs[0] ?? { field: "label", value: "" };
    const term = terms.find((t) => first.value.toLowerCase().includes(t)) ?? terms[0] ?? "";
    scored.push({
      rank: !terms.length || matched.some((f) => f.field === "title" || f.field === "label") ? 0 : 1,
      hit: {
        id: item.id,
        kind: item.kind,
        label: label(item),
        matchedFields: matched.map((f) => f.field),
        snippet: snippet(first.value, term),
        ...(item.fileName ? { fileName: item.fileName, mime: item.mime } : {}),
        ...kindExtras(item, SEARCH_MAX_TASKS),
        ...(item.kind === "contact" && item.contact && (item.contact.role || item.contact.company)
          ? {
              contact: {
                ...(item.contact.role ? { role: item.contact.role } : {}),
                ...(item.contact.company ? { company: item.contact.company } : {}),
              },
            }
          : {}),
        strings: degree.get(item.id) ?? 0,
        updatedAt: item.updatedAt,
      },
    });
  }
  scored.sort(
    (a, b) =>
      a.rank - b.rank ||
      b.hit.updatedAt.localeCompare(a.hit.updatedAt) ||
      a.hit.id.localeCompare(b.hit.id),
  );
  return { total: scored.length, hits: scored.slice(opts.offset ?? 0, (opts.offset ?? 0) + opts.limit).map((s) => s.hit) };
}

/**
 * Everything stored about one item, text exactly as saved. No file contents.
 * Lists at most `maxStrings` of its strings, ordered by string id.
 */
export function describe(board: Board, id: string, maxStrings: number) {
  const item = board.items.find((i) => i.id === id);
  if (!item) return null;
  const byId = new Map(board.items.map((i) => [i.id, i]));
  const direct = board.links
    .filter((l) => l.from === id || l.to === id)
    .sort((a, b) => a.id.localeCompare(b.id));
  const strings = direct
    .slice(0, maxStrings)
    .map((l) => {
      const other = l.from === id ? l.to : l.from;
      const o = byId.get(other);
      return {
        stringId: l.id,
        otherId: other,
        otherKind: o?.kind,
        otherLabel: o ? label(o) : "",
        otherText: o?.text ?? "",
        color: l.color,
      };
    });
  const split = item.kind === "card" ? splitText(item.text) : undefined;
  return {
    id: item.id,
    kind: item.kind,
    text: item.text,
    ...(split ? { title: split.title, body: split.body } : {}),
    ...kindExtras(item, Number.MAX_SAFE_INTEGER),
    ...(item.kind === "contact" ? { contact: item.contact ?? emptyContact() } : {}),
    ...(item.fileId
      ? { file: { name: item.fileName ?? "file", mime: item.mime ?? "application/octet-stream", contents: "not included" } }
      : {}),
    color: item.color,
    pin: item.pin,
    position: { x: item.x, y: item.y, w: item.w, h: item.h },
    updatedAt: item.updatedAt,
    stringsTotal: direct.length,
    stringsReturned: strings.length,
    stringsTruncated: direct.length > strings.length,
    strings,
  };
}

/**
 * Breadth-first walk over red strings, treating them as undirected. Every
 * item is visited once, so cycles are safe, and `hops` is the shortest
 * number of strings from the start. Stops at `maxHops` or `maxItems`.
 * Edges between returned items (parallel strings each count) are capped at
 * `maxEdges`, nearest to the start first; that cap never drops items.
 */
export function neighborhood(board: Board, startId: string, maxHops: number, maxItems: number, maxEdges: number) {
  const byId = new Map(board.items.map((i) => [i.id, i]));
  const start = byId.get(startId);
  if (!start) return null;
  const adj = new Map<string, Link[]>();
  for (const l of board.links) {
    if (!byId.has(l.from) || !byId.has(l.to) || l.from === l.to) continue;
    for (const end of [l.from, l.to]) {
      if (!adj.has(end)) adj.set(end, []);
      adj.get(end)!.push(l);
    }
  }
  const order = (a: Link, b: Link) => a.id.localeCompare(b.id);
  for (const list of adj.values()) list.sort(order);

  const hops = new Map<string, number>([[startId, 0]]);
  let frontier = [startId];
  let truncatedByItems = false;
  let moreBeyondHops = false;
  for (let depth = 1; depth <= maxHops && frontier.length; depth++) {
    const next: string[] = [];
    for (const id of frontier) {
      for (const l of adj.get(id) ?? []) {
        const other = l.from === id ? l.to : l.from;
        if (hops.has(other)) continue;
        if (hops.size >= maxItems) {
          truncatedByItems = true;
          continue;
        }
        hops.set(other, depth);
        next.push(other);
      }
    }
    frontier = next;
  }
  if (!truncatedByItems) {
    // Is anything reachable past the hop limit?
    moreBeyondHops = frontier.some((id) =>
      (adj.get(id) ?? []).some((l) => !hops.has(l.from === id ? l.to : l.from)),
    );
  }

  const items = [...hops.entries()]
    .map(([id, h]) => {
      const it = byId.get(id)!;
      return { id, kind: it.kind, label: label(it), line: it.text, hops: h };
    })
    .sort((a, b) => a.hops - b.hops || a.id.localeCompare(b.id));
  const connections = (connections: { id: string; a: string; b: string; color: string }[]) => connections.map((edge) => {
    const from = byId.get(edge.a)!;
    const to = byId.get(edge.b)!;
    return {
      id: edge.id,
      line: `${label(from) || from.text} ↔ ${label(to) || to.text}`,
      from: { id: from.id, kind: from.kind, line: from.text },
      to: { id: to.id, kind: to.kind, line: to.text },
      color: edge.color,
    };
  });
  const seen = new Set<string>();
  const edges: { id: string; a: string; b: string; color: string }[] = [];
  let edgesToOmitted = 0;
  for (const l of board.links) {
    if (seen.has(l.id) || l.from === l.to) continue;
    seen.add(l.id);
    const inA = hops.has(l.from);
    const inB = hops.has(l.to);
    if (inA && inB) edges.push({ id: l.id, a: l.from, b: l.to, color: l.color });
    else if (inA || inB) edgesToOmitted++;
  }
  const near = (e: { a: string; b: string }) => {
    const ha = hops.get(e.a)!;
    const hb = hops.get(e.b)!;
    return [Math.min(ha, hb), Math.max(ha, hb)];
  };
  edges.sort((x, y) => {
    const [x1, x2] = near(x);
    const [y1, y2] = near(y);
    return x1 - y1 || x2 - y2 || x.id.localeCompare(y.id);
  });
  const shown = edges.slice(0, maxEdges);
  return {
    start: startId,
    maxHops,
    maxItems,
    maxEdges,
    items,
    edges: shown,
    connections: connections(shown),
    itemsReturned: items.length,
    itemsTruncated: truncatedByItems || moreBeyondHops,
    truncatedByItemLimit: truncatedByItems,
    moreBeyondHopLimit: moreBeyondHops,
    edgesTotal: edges.length,
    edgesReturned: shown.length,
    edgesTruncated: edges.length > shown.length,
    edgesToOmittedItems: edgesToOmitted,
  };
}

/** The string between two items in either direction, if there is one. */
export function findString(board: Board, a: string, b: string): Link | undefined {
  return board.links.find((l) => (l.from === a && l.to === b) || (l.from === b && l.to === a));
}

/**
 * A stable id for the string between two items, the same whichever end comes
 * first. A retried or repeated tie writes the same row instead of a second one.
 */
export function stringId(a: string, b: string): string {
  const [x, y] = a < b ? [a, b] : [b, a];
  return `s-${createHash("sha256").update(`${x}\n${y}`).digest("base64url").slice(0, 32)}`;
}

function hash(id: string): number {
  return createHash("sha256").update(id).digest().readUInt32BE(0);
}

export type PinKind = "note" | "card" | "todo" | "link" | "contact";

export interface NewPinned {
  kind: PinKind;
  text: string;
  contact?: Contact;
  color?: NoteColor;
  nearId?: string;
  /** Overrides the kind's default size (uploads). */
  size?: { w: number; h: number };
}

/**
 * A new item with the app's default look: note 190×180 yellow, card 250×130
 * white with a red pin, to-do 250×200 white, link 240×110 white. Notes,
 * cards and to-dos grow taller with their text. Placed beside `nearId` if
 * given, otherwise to the right of everything on the board, never on top of
 * another item.
 */
/** The app's default size for a kind, taller for longer note, card or to-do text. */
export function defaultSize(kind: PinKind, text: string): { w: number; h: number } {
  const wide = kind !== "note";
  const lines = text.split("\n").reduce((n, line) => n + Math.max(1, Math.ceil(line.length / (wide ? 30 : 22))), 0);
  const w = { note: 190, card: 250, todo: 250, link: 240, contact: 290 }[kind];
  const minH = { note: 180, card: 130, todo: 200, link: 110, contact: 114 }[kind];
  const h = kind === "link" || kind === "contact" ? minH : Math.min(600, Math.max(minH, 50 + lines * (kind === "todo" ? 28 : 24)));
  return { w, h };
}

export function emptyContact(): Contact {
  return { email: "", phone: "", company: "", role: "", website: "", description: "", custom: [] };
}

export function placeNew(board: Board, id: string, input: NewPinned): Item {
  const card = input.kind === "card";
  const paper = input.kind === "note";
  const { w, h } = input.size ?? defaultSize(input.kind, input.text);
  const gap = 40;
  const off = offCork(board.items, board.links);
  const seen = board.items.filter((i) => !off.has(i.id));
  let x = 0;
  let y = 0;
  const near = input.nearId ? board.items.find((i) => i.id === input.nearId) : undefined;
  if (near) {
    x = near.x + near.w + gap;
    y = near.y;
  } else if (seen.length) {
    x = Math.max(...seen.map((i) => i.x + i.w)) + gap * 2;
    y = Math.min(...seen.map((i) => i.y));
  }
  const overlaps = (px: number, py: number) =>
    seen.some((i) => px < i.x + i.w + 10 && px + w + 10 > i.x && py < i.y + i.h + 10 && py + h + 10 > i.y);
  for (let tries = 0; tries < 200 && overlaps(x, y); tries++) y += 40;
  const r = hash(id);
  const tilt = (((r % 61) - 30) / 10) * (paper ? 1 : 0.5);
  const z = board.items.reduce((m, i) => Math.max(m, i.z), 0) + 1;
  return {
    id,
    kind: input.kind,
    x: Math.round(x),
    y: Math.round(y),
    w,
    h,
    rot: Math.round(tilt * 10) / 10,
    z,
    color: input.color ?? (paper ? "yellow" : "white"),
    pin: input.kind === "contact" ? "blue" : card ? "red" : (PIN_COLORS[r % 4] as PinColor),
    text: input.text,
    ...(input.contact ? { contact: input.contact } : {}),
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Builds the stored text from a title and body the same way the app does:
 * title on the first line, body after it. Wording is kept exactly; nothing
 * is trimmed, reworded or truncated. Returns an error message instead when
 * the input can't be stored as given.
 */
export function composeText(title: string | undefined, body: string | undefined, kind: "note" | "card"): string | { error: string } {
  if (title !== undefined && /[\r\n]/.test(title)) return { error: "title must be one line; put the rest in body" };
  if (kind === "card" && !title?.trim()) return { error: "a card needs a title (its first line)" };
  const parts = [title, body].filter((p): p is string => p !== undefined && p !== "");
  if (!parts.length) return { error: "give a title, a body or both" };
  const text = parts.join("\n");
  if (text.length > MAX_TEXT) return { error: `text is ${text.length} characters; the board keeps at most ${MAX_TEXT}` };
  return text;
}

const PREFIX_LIKE = /^\s*(\[[ xX]?\]|[-*])/;

/**
 * Builds a to-do's stored text the way the app writes it: the title on the
 * first line, then one task per line, "[x] " in front of a done one. A task
 * that would otherwise read as marked (it starts with "[", "-" or "*") gets
 * "[ ] " in front so its own wording comes back exactly.
 */
export function composeTodo(
  title: string | undefined,
  tasks: { text: string; done?: boolean }[] | undefined,
): string | { error: string } {
  const head = title ?? "To do";
  if (/[\r\n]/.test(head)) return { error: "title must be one line" };
  if (!head.trim()) return { error: "a to-do needs a title (its first line); leave it out for \"To do\"" };
  const list = tasks ?? [];
  if (list.length > TODO_MAX_TASKS) return { error: `at most ${TODO_MAX_TASKS} tasks` };
  const lines = [head];
  for (const [i, t] of list.entries()) {
    if (/[\r\n]/.test(t.text)) return { error: `task ${i + 1} must be one line` };
    if (!t.text.trim()) return { error: `task ${i + 1} is empty` };
    if (t.text !== t.text.trim()) return { error: `task ${i + 1} has spaces at the start or end` };
    lines.push(t.done ? `[x] ${t.text}` : PREFIX_LIKE.test(t.text) ? `[ ] ${t.text}` : t.text);
  }
  // An empty last line gives the app somewhere to type the first task, as its own new to-do does.
  const text = lines.join("\n") + (list.length ? "" : "\n");
  if (text.length > MAX_TEXT) return { error: `text is ${text.length} characters; the board keeps at most ${MAX_TEXT}` };
  const back = todoParts(text);
  const same =
    back.title === head.trim() &&
    back.tasks.length === list.length &&
    back.tasks.every((t, i) => t.text === list[i].text && t.done === !!list[i].done);
  if (!same) return { error: "the tasks would not read back exactly as given" };
  return text;
}

/** A link's stored text: the web address, then an optional title line. */
export function composeLink(url: string | undefined, title: string | undefined): string | { error: string } {
  if (!url) return { error: "a link needs a url" };
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { error: "url is not a web address" };
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return { error: "url must start with https:// or http://" };
  if (/[\s)]/.test(url)) return { error: "url can't contain spaces or \")\"" };
  if (title !== undefined && /[\r\n]/.test(title)) return { error: "title must be one line" };
  if (title !== undefined && /https?:\/\//.test(title)) return { error: "title can't contain a web address" };
  const text = title ? `${url}\n${title}` : url;
  if (text.length > MAX_TEXT) return { error: `text is ${text.length} characters; the board keeps at most ${MAX_TEXT}` };
  const back = linkParts(text);
  if (back.url !== url || back.title !== (title ?? "").replace(/\s+/g, " ").trim()) {
    return { error: "the link would not read back exactly as given" };
  }
  return text;
}

/**
 * Finds one task of a to-do by its line number or by its text (exact, then
 * ignoring case). Returns an error message when none or several match.
 */
export function findTask(item: Item, by: { line?: number; text?: string }): TodoTask | { error: string } {
  const { tasks } = todoParts(item.text);
  if (by.line !== undefined) {
    const t = tasks.find((x) => x.line === by.line);
    return t ?? { error: `no task on line ${by.line}; get_item lists each task's line` };
  }
  const want = (by.text ?? "").trim();
  let found = tasks.filter((x) => x.text === want);
  if (!found.length) found = tasks.filter((x) => x.text.toLowerCase() === want.toLowerCase());
  if (found.length === 1) return found[0];
  if (!found.length) return { error: `no task reads "${want}"; get_item lists the tasks` };
  return { error: `${found.length} tasks read "${want}"; pass line instead (get_item lists each task's line)` };
}

export const NOTE_COLOR_LIST = NOTE_COLORS;
