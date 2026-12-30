import { contactNames } from "./contacts";
import { itemRefs } from "./itemRefs";
import { getTask, listColumns } from "./sheets";
import { listBoards } from "./boards";
import { listSessions } from "./sessions";
import { todoTies } from "./todos";

const PINNABLE = new Set(["card", "note", "contact", "todo"]);
const short = (s: string) => (s.length > 60 ? `${s.slice(0, 59)}…` : s);

/** A task's people and where it is pinned, with the choices for both. Null when the account can't see it. */
export async function taskEditor(account: string, id: string) {
  const task = await getTask(account, id);
  if (!task) return null;
  const [contacts, items, ties, boards, sessions, columns] = await Promise.all([
    contactNames(account), itemRefs(account), todoTies(account), listBoards(account), listSessions(account, 50, { taskId: id }), listColumns(account, "tasks"),
  ]);
  const label = new Map(items.map((i) => [i.id, i.label]));
  const cardOf = new Map(ties.map((t) => [t.todo, t.card]));
  const tied = new Set(ties.map((t) => t.card));
  const todoLabel = (todo: string) => {
    const card = cardOf.get(todo);
    const own = short(label.get(todo) ?? "To do");
    return card ? `${short(label.get(card) ?? "")} › ${own}` : own;
  };
  return {
    people: task.people,
    // "Linked rows" columns, such as the Linked PRs that GitHub sync fills in.
    relations: columns.filter((c) => c.type === "relation").map((c) => {
      const held = task.fields[c.id];
      return { id: c.id, name: c.name, links: (Array.isArray(held) ? (held as string[]) : []).map((v) => ({ id: v, label: short(label.get(v) ?? "?") })) };
    }),
    rows: boards.map((b) => ({ id: b.id, name: b.name, items: items.filter((i) => i.boardId === b.id).map((i) => ({ value: i.id, label: short(i.label) })) })),
    sessions: sessions.map((s) => ({ id: s.id, url: s.url, createdAt: s.createdAt })),
    contacts: contacts.map((c) => c.name),
    pinned: task.itemId ? `i:${task.boardId}:${task.itemId}` : task.boardId ? `b:${task.boardId}` : "",
    projects: boards.map((b) => {
      const mine = items.filter((i) => i.boardId === b.id && PINNABLE.has(i.kind));
      // A card that already has a to-do is reached through that to-do.
      const cards = [
        ...mine.filter((i) => i.kind === "todo").map((i) => ({ value: `i:${b.id}:${i.id}`, label: todoLabel(i.id) })),
        ...mine.filter((i) => i.kind !== "todo" && !tied.has(i.id)).map((i) => ({ value: `i:${b.id}:${i.id}`, label: `${short(i.label)} › + new to-do` })),
      ].sort((a, z) => a.label.localeCompare(z.label));
      return { id: b.id, name: b.name, cards };
    }),
  };
}
