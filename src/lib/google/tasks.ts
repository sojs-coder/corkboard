import type { Task, TaskAttachment, TaskGoogle, TaskStatus } from "../sheets";
import { pool } from "../accounts/db";
import { createTask, deleteTask, listTasks, updateTask } from "../accounts/sheets";
import { listeners } from "../accounts/taskHooks";
import { gfetch, googleAccounts, googleConfigured } from "./auth";

/**
 * Two-way sync between corkboard tasks and Google Tasks.
 *
 * Corkboard → Google: a task hook pushes creates and edits (title, done,
 * due) to the task's Google copy, making one in the first connected
 * account's default list when there's none yet.
 * Google → corkboard: syncGoogleTasks pulls every list of every connected
 * account (only what changed since the last pull). Conflicts go to whichever
 * side was written last.
 */

const API = "https://tasks.googleapis.com/tasks/v1";

type GTask = {
  id: string; title?: string; notes?: string; status?: "needsAction" | "completed"; due?: string; updated: string; deleted?: boolean; selfLink?: string;
  /** Read-only in Google's API: the email, Chat message or Keep note a task came from. */
  links?: { type?: string; description?: string; link?: string }[];
  assignmentInfo?: { linkToTask?: string; surfaceType?: string; driveResourceInfo?: { driveFileId?: string } };
};
type GList = { id: string; title: string };
type Page<T> = { items?: T[]; nextPageToken?: string };

// ---- pure helpers (self-checked below) ----------------------------------------

/** YYYY-MM-DD → the RFC3339 midnight Google Tasks wants. */
export const dueToGoogle = (d: string | null): string | null => (d ? `${d}T00:00:00.000Z` : null);
/** Google's RFC3339 due → YYYY-MM-DD (only the date part means anything). */
export const dueFromGoogle = (d: string | undefined | null): string | null => (d && /^\d{4}-\d{2}-\d{2}/.test(d) ? d.slice(0, 10) : null);

/** The date a task shows in Google: its due, else its hard stop. */
const taskDue = (t: Pick<Task, "due" | "hardDue">) => t.due ?? t.hardDue;

export const googleBody = (t: Pick<Task, "title" | "notes" | "status" | "due" | "hardDue">) => ({
  title: t.title,
  notes: t.notes,
  status: t.status === "done" ? "completed" : "needsAction",
  due: dueToGoogle(taskDue(t)),
  // Google keeps completed=now when status goes completed; clear it on reopen.
  ...(t.status === "done" ? {} : { completed: null }),
});

/** Corkboard status after pulling a Google status: keep "doing" while it's still open. */
export const statusFromGoogle = (g: GTask["status"], current: TaskStatus | null): TaskStatus =>
  g === "completed" ? "done" : current && current !== "done" ? current : "todo";

/**
 * What to do with a linked pair: nothing when they already agree, otherwise
 * the side written last wins.
 */
export function decide(t: Pick<Task, "title" | "notes" | "status" | "due" | "hardDue" | "updatedAt">, g: Pick<GTask, "title" | "notes" | "status" | "due" | "updated">): "same" | "pull" | "push" {
  const same = (g.title ?? "") === t.title && (g.notes ?? "") === t.notes && (g.status === "completed") === (t.status === "done") && dueFromGoogle(g.due) === taskDue(t);
  if (same) return "same";
  return Date.parse(g.updated) > Date.parse(t.updatedAt) ? "pull" : "push";
}

const LINK_NAMES: Record<string, string> = { email: "Email", generic: "Link", chat_message: "Chat message", keep_note: "Keep note" };

/** Google's read-only links on a task (and the Doc it was assigned from), as attachments. */
export function googleAttachments(g: Pick<GTask, "links" | "assignmentInfo">): TaskAttachment[] {
  const out: TaskAttachment[] = [];
  for (const l of g.links ?? [])
    if (l.link && /^https?:/i.test(l.link)) out.push({ name: (l.description || LINK_NAMES[l.type ?? ""] || "Link").slice(0, 300), url: l.link, from: "google" });
  const doc = g.assignmentInfo?.driveResourceInfo?.driveFileId;
  if (doc && /^[\w-]+$/.test(doc)) out.push({ name: "Google Doc", url: `https://docs.google.com/document/d/${doc}`, from: "google" });
  else if (g.assignmentInfo?.linkToTask && /^https?:/i.test(g.assignmentInfo.linkToTask))
    out.push({ name: g.assignmentInfo.surfaceType === "SPACE" ? "Chat space" : "Source", url: g.assignmentInfo.linkToTask, from: "google" });
  return out;
}

/** A task's own attachments plus Google's current ones (which replace any Google ones it had). */
export const withGoogleAttachments = (mine: TaskAttachment[], g: Pick<GTask, "links" | "assignmentInfo">) =>
  [...mine.filter((a) => a.from !== "google"), ...googleAttachments(g)];

/** The list id inside a Google task's selfLink, for tasks made in "@default". */
export const listOf = (selfLink: string | undefined, fallback: string) => /\/lists\/([^/]+)\/tasks\//.exec(selfLink ?? "")?.[1] ?? fallback;

// ---- schema -----------------------------------------------------------------------

let ready: Promise<void> | null = null;
const ensureTable = () =>
  (ready ??= pool()
    .query(`create table if not exists cb_google_task_sync (
      google_account_id text primary key references cb_google_accounts(id) on delete cascade,
      synced_at timestamptz not null)`)
    .then(() => undefined)
    .catch((err) => { ready = null; throw err; }));

// ---- Google calls ------------------------------------------------------------------

/** The corkboard account that connected a Google account (a shared board's task may be someone else's). */
async function ownerOf(googleAccountId: string): Promise<string | null> {
  const r = await pool().query<{ account_id: string }>("select account_id from cb_google_accounts where id = $1", [googleAccountId]);
  return r.rows[0]?.account_id ?? null;
}

async function pages<T>(accountId: string, gid: string, url: string): Promise<T[]> {
  const out: T[] = [];
  let token: string | undefined;
  do {
    const u = new URL(url);
    u.searchParams.set("maxResults", "100");
    if (token) u.searchParams.set("pageToken", token);
    const p = await gfetch<Page<T>>(accountId, gid, u.toString());
    out.push(...(p.items ?? []));
    token = p.nextPageToken;
  } while (token && out.length < 20000);
  return out;
}

const taskUrl = (g: TaskGoogle) => `${API}/lists/${encodeURIComponent(g.listId)}/tasks/${encodeURIComponent(g.taskId)}`;

/** Creates or updates a task's Google copy. Returns the link to store, or null when there's nowhere to push. */
async function push(accountId: string, task: Task): Promise<TaskGoogle | null> {
  if (task.google) {
    const owner = await ownerOf(task.google.googleAccountId);
    if (!owner) return null;
    const g = await gfetch<GTask>(owner, task.google.googleAccountId, taskUrl(task.google), { method: "PATCH", json: googleBody(task) });
    return { ...task.google, updated: g.updated };
  }
  const [first] = await googleAccounts(accountId);
  if (!first) return null;
  const list = await listFor(accountId, first.id, task.boardId);
  const g = await gfetch<GTask>(accountId, first.id, `${API}/lists/${encodeURIComponent(list)}/tasks`, { method: "POST", json: googleBody(task) });
  return { googleAccountId: first.id, listId: listOf(g.selfLink, list), taskId: g.id, updated: g.updated };
}

/** The Google list a board's tasks go in: the one named like the board (the pull maps it back), made when missing. Loose tasks: the default list. */
async function listFor(accountId: string, gid: string, boardId: string | null): Promise<string> {
  if (!boardId) return "@default";
  const r = await pool().query<{ name: string }>("select name from cb_boards where id = $1", [boardId]);
  const name = r.rows[0]?.name.trim();
  if (!name) return "@default";
  // ponytail: lists every time a new task is pushed; cache per sync if that gets chatty.
  const found = (await pages<GList>(accountId, gid, `${API}/users/@me/lists`)).find((l) => l.title.trim().toLowerCase() === name.toLowerCase());
  if (found) return found.id;
  return (await gfetch<GList>(accountId, gid, `${API}/users/@me/lists`, { method: "POST", json: { title: name } })).id;
}

/** Deletes a task's Google copy. Call after deleting the corkboard task (DELETE /api/tasks/[id] does). Never throws. */
export async function deleteGoogleCopy(task: Pick<Task, "google">): Promise<void> {
  if (!task.google || !googleConfigured()) return;
  try {
    const owner = await ownerOf(task.google.googleAccountId);
    if (owner) await gfetch(owner, task.google.googleAccountId, taskUrl(task.google), { method: "DELETE" });
  } catch (err) {
    if ((err as { status?: number }).status !== 404) console.error("google tasks delete:", (err as Error).message);
  }
}

// Corkboard → Google, after every create or edit from a person or the MCP.
listeners.push(async (accountId, task) => {
  // Feed-synced issues stay out of Google Tasks: a repo can hold hundreds.
  if (!googleConfigured() || task.src === "github-feed") return;
  const link = await push(accountId, task);
  // Setting `google` here doesn't re-run hooks: they only run from routes.
  if (link) await updateTask(accountId, task.id, { google: link });
});

// ---- Google → corkboard ---------------------------------------------------------

export type SyncResult = { created: number; updated: number; pushed: number; unlinked: number; deleted: number; errors: string[] };

const running = new Map<string, Promise<SyncResult>>();

/** Pulls every connected Google account's tasks into corkboard. Concurrent calls for one account share a run. */
export function syncGoogleTasks(accountId: string): Promise<SyncResult> {
  let p = running.get(accountId);
  if (!p) {
    p = runSync(accountId).finally(() => running.delete(accountId));
    running.set(accountId, p);
  }
  return p;
}

async function runSync(accountId: string): Promise<SyncResult> {
  const res: SyncResult = { created: 0, updated: 0, pushed: 0, unlinked: 0, deleted: 0, errors: [] };
  if (!googleConfigured()) return res;
  const accounts = await googleAccounts(accountId);
  if (!accounts.length) return res;
  await ensureTable();
  const boards = await pool().query<{ id: string; name: string }>(
    `select b.id, b.name from cb_board_members m join cb_boards b on b.id = m.board_id where m.account_id = $1`, [accountId]);
  const boardByName = new Map(boards.rows.map((b) => [b.name.trim().toLowerCase(), b.id]));

  for (const ga of accounts) {
    try {
      const started = new Date();
      const last = await pool().query<{ synced_at: Date }>("select synced_at from cb_google_task_sync where google_account_id = $1", [ga.id]);
      // A minute of overlap; pairs that already agree are skipped.
      const since = last.rows[0] ? new Date(last.rows[0].synced_at.getTime() - 60_000).toISOString() : null;
      const linked = new Map<string, Task>();
      for (const t of await listTasks(accountId)) if (t.google?.googleAccountId === ga.id) linked.set(t.google.taskId, t);
      const seen = new Set<string>();

      for (const list of await pages<GList>(accountId, ga.id, `${API}/users/@me/lists`)) {
        const u = new URL(`${API}/lists/${encodeURIComponent(list.id)}/tasks`);
        u.searchParams.set("showCompleted", "true");
        u.searchParams.set("showHidden", "true");
        u.searchParams.set("showDeleted", "true");
        if (since) u.searchParams.set("updatedMin", since);
        for (const g of await pages<GTask>(accountId, ga.id, u.toString())) {
          seen.add(g.id);
          const t = linked.get(g.id);
          const link: TaskGoogle = { googleAccountId: ga.id, listId: list.id, taskId: g.id, updated: g.updated };
          // Deleted in Google: gone here too, off its to-do card with it.
          if (g.deleted) {
            if (t && (await deleteTask(accountId, t.id))) res.deleted++;
            continue;
          }
          const title = (g.title ?? "").trim().slice(0, 500);
          if (!t) {
            if (!title) continue;
            await createTask(accountId, {
              title, notes: (g.notes ?? "").slice(0, 8192), attachments: googleAttachments(g),
              status: statusFromGoogle(g.status, null), due: dueFromGoogle(g.due), src: "google", google: link,
              boardId: boardByName.get(list.title.trim().toLowerCase()) ?? null,
            });
            res.created++;
            continue;
          }
          const what = decide(t, g);
          const attachments = withGoogleAttachments(t.attachments, g);
          const attChanged = JSON.stringify(attachments) !== JSON.stringify(t.attachments);
          if (what === "pull" && title) {
            await updateTask(accountId, t.id, {
              title, notes: (g.notes ?? "").slice(0, 8192), attachments, status: statusFromGoogle(g.status, t.status), due: dueFromGoogle(g.due), google: link,
            });
            res.updated++;
          } else {
            if (what === "push") {
              const pushed = await push(accountId, { ...t, google: link });
              if (pushed) await updateTask(accountId, t.id, { google: pushed });
              res.pushed++;
            }
            // Google's links are read-only there, so they never conflict: just take them.
            if (attChanged) await updateTask(accountId, t.id, { attachments });
          }
        }
      }
      // A full pull sees every live task: links to anything else are stale (its list was deleted).
      if (!since) for (const [gid, t] of linked) if (!seen.has(gid)) { await updateTask(accountId, t.id, { google: null }); res.unlinked++; }
      // Open tasks that never reached Google (made before it was connected, or a push failed): send them now.
      if (ga.id === accounts[0].id)
        for (const t of await listTasks(accountId))
          if (!t.google && t.status !== "done" && t.src !== "github-feed") {
            const link = await push(accountId, t);
            if (link) { await updateTask(accountId, t.id, { google: link }); res.pushed++; }
          }
      await pool().query(
        `insert into cb_google_task_sync (google_account_id, synced_at) values ($1, $2)
         on conflict (google_account_id) do update set synced_at = excluded.synced_at`, [ga.id, started]);
    } catch (err) {
      res.errors.push(`${ga.email}: ${(err as Error).message}`);
    }
  }
  return res;
}

// ---- background ---------------------------------------------------------------------

const EVERY = 5 * 60_000;

/** Syncs every account with a connected Google account every 5 minutes. Safe to call twice (dev HMR). */
export function startGoogleSync(): void {
  const g = globalThis as { __cbGoogleSync?: boolean };
  if (g.__cbGoogleSync) return;
  g.__cbGoogleSync = true;
  const tick = async () => {
    if (!googleConfigured()) return;
    try {
      const r = await pool().query<{ account_id: string }>("select distinct account_id from cb_google_accounts");
      for (const { account_id } of r.rows) {
        const out = await syncGoogleTasks(account_id).catch((err) => ({ errors: [(err as Error).message] }));
        if (out.errors.length) console.error("google tasks sync:", out.errors.join("; "));
      }
    } catch (err) {
      console.error("google tasks sync:", (err as Error).message);
    }
  };
  setInterval(tick, EVERY).unref?.();
}

// Self-check: GOOGLE_TASKS_SELFCHECK=1 npx vite-node src/lib/google/tasks.ts
if (process.env.GOOGLE_TASKS_SELFCHECK) {
  const eq = (a: unknown, b: unknown) => {
    if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${JSON.stringify(a)} != ${JSON.stringify(b)}`);
  };
  eq(dueToGoogle("2026-12-19"), "2026-12-19T00:00:00.000Z");
  eq(dueToGoogle(null), null);
  eq(dueFromGoogle("2026-12-19T00:00:00.000Z"), "2026-12-19");
  eq(dueFromGoogle(dueToGoogle("2027-01-02")), "2027-01-02");
  eq(dueFromGoogle(undefined), null);
  eq(statusFromGoogle("completed", "doing"), "done");
  eq(statusFromGoogle("needsAction", "doing"), "doing");
  eq(statusFromGoogle("needsAction", "done"), "todo");
  eq(listOf("https://www.googleapis.com/tasks/v1/lists/MTIz/tasks/abc", "@default"), "MTIz");
  eq(listOf(undefined, "@default"), "@default");
  const t = { title: "Ship", notes: "", status: "todo" as const, due: "2026-12-20", hardDue: null, updatedAt: "2026-12-19T10:00:00.000Z" };
  eq(decide(t, { title: "Ship", status: "needsAction", due: "2026-12-20T00:00:00.000Z", updated: "2026-12-19T11:00:00.000Z" }), "same");
  eq(decide(t, { title: "Ship it", status: "needsAction", due: "2026-12-20T00:00:00.000Z", updated: "2026-12-19T11:00:00.000Z" }), "pull");
  eq(decide(t, { title: "Ship it", status: "needsAction", due: "2026-12-20T00:00:00.000Z", updated: "2026-12-19T09:00:00.000Z" }), "push");
  eq(decide({ ...t, status: "doing" }, { title: "Ship", status: "completed", due: "2026-12-20T00:00:00.000Z", updated: "2026-12-19T11:00:00.000Z" }), "pull");
  eq(decide({ ...t, due: null, hardDue: "2026-12-20" }, { title: "Ship", status: "needsAction", due: "2026-12-20T00:00:00.000Z", updated: "2026-12-19T09:00:00.000Z" }), "same");
  eq(googleBody({ title: "x", notes: "n", status: "done", due: null, hardDue: null }), { title: "x", notes: "n", status: "completed", due: null });
  eq(decide(t, { title: "Ship", notes: "more", status: "needsAction", due: "2026-12-20T00:00:00.000Z", updated: "2026-12-19T11:00:00.000Z" }), "pull");
  const ga = googleAttachments({ links: [{ type: "email", description: "Re: deck", link: "https://mail.google.com/x" }, { type: "generic", link: "javascript:alert(1)" }],
    assignmentInfo: { driveResourceInfo: { driveFileId: "abc_1" } } });
  eq(ga, [{ name: "Re: deck", url: "https://mail.google.com/x", from: "google" }, { name: "Google Doc", url: "https://docs.google.com/document/d/abc_1", from: "google" }]);
  eq(withGoogleAttachments([{ name: "mine.pdf", boardId: "b1", fileId: "f1" }, { name: "old", url: "https://x", from: "google" }], { links: [] }),
    [{ name: "mine.pdf", boardId: "b1", fileId: "f1" }]);
  console.log("google tasks self-check ok");
}
