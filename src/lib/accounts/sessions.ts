import { randomUUID } from "node:crypto";
import type { Task, TaskGithub } from "../sheets";
import { ciOf, FIRE_URL, firePrompt, fireResult, pickPr, reviewOf, type GhCheckRun, type GhCombined, type GhPull, type GhReview } from "../codeSessions";
import { bodyHash, cleanTargets, githubToken, headers } from "./github";
import { canStoreTokens, seal, unseal } from "./secrets";
import { getTask, updateTask } from "./sheets";
import { afterTaskChange } from "./taskHooks";
import { pool } from "./db";

// Claude Code cloud sessions: one routine per board (its fire URL and sealed
// token), a row per session started, and status read back from GitHub.

const MEMBER = "exists (select 1 from cb_board_members m where m.board_id = $2 and m.account_id = $1)";

// ---- routines -----------------------------------------------------------------

/** A board's routine as the browser sees it: never the token. */
export type RoutineInfo = { boardId: string; boardName: string; repo: string | null; fireUrl: string | null; prompt: string; hasToken: boolean };

export async function listRoutines(accountId: string): Promise<RoutineInfo[]> {
  const r = await pool().query<{ id: string; name: string; repo: string | null; fire_url: string | null; prompt: string | null; has_token: boolean }>(
    `select b.id, b.name, r.repo, r.fire_url, r.prompt, r.token is not null as has_token
     from cb_board_members m join cb_boards b on b.id = m.board_id left join cb_routines r on r.board_id = b.id
     where m.account_id = $1 order by b.created_at, b.id`,
    [accountId],
  );
  return r.rows.map((x) => ({ boardId: x.id, boardName: x.name, repo: x.repo, fireUrl: x.fire_url, prompt: x.prompt ?? "", hasToken: !!x.has_token && !!x.repo }));
}

/** Members only. A missing token keeps the stored one; a new routine needs one. */
export async function setRoutine(
  accountId: string, boardId: string, input: unknown,
): Promise<"ok" | "not-found" | "no-secrets" | { error: string }> {
  if (!canStoreTokens()) return "no-secrets";
  const o = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const repo = cleanTargets(typeof o.repo === "string" ? o.repo : "")?.[0];
  if (!repo || !repo.includes("/")) return { error: "Repo must be owner/repo." };
  const fireUrl = typeof o.fireUrl === "string" ? o.fireUrl.trim() : "";
  if (!FIRE_URL.test(fireUrl)) return { error: "Fire URL must be https://api.anthropic.com/v1/claude_code/routines/<id>/fire." };
  const token = typeof o.token === "string" ? o.token.trim() : "";
  if (token && (token.length > 1000 || /\s/.test(token))) return { error: "That token doesn't look right." };
  const prompt = typeof o.prompt === "string" ? o.prompt.trim() : "";
  if (prompt.length > 4000) return { error: "Keep the prompt under 4000 characters." };
  const r = token
    ? await pool().query(
        `insert into cb_routines (board_id, repo, fire_url, token, prompt) select $2, $3, $4, $5, $6 where ${MEMBER}
         on conflict (board_id) do update set repo = $3, fire_url = $4, token = $5, prompt = $6`,
        [accountId, boardId, repo, fireUrl, seal(token), prompt])
    : await pool().query(`update cb_routines set repo = $3, fire_url = $4, prompt = $5 where board_id = $2 and ${MEMBER}`, [accountId, boardId, repo, fireUrl, prompt]);
  if (r.rowCount) return "ok";
  const member = await pool().query(`select ${MEMBER} as ok`, [accountId, boardId]);
  return member.rows[0]?.ok ? { error: "Paste the routine's token." } : "not-found";
}

export async function deleteRoutine(accountId: string, boardId: string): Promise<boolean> {
  const r = await pool().query(`delete from cb_routines where board_id = $2 and ${MEMBER}`, [accountId, boardId]);
  return (r.rowCount ?? 0) > 0;
}

// ---- starting a session ---------------------------------------------------------

/** Fires the board's routine on the task's issue. The updated task, or an error with its HTTP status. */
export async function startTask(accountId: string, taskId: string): Promise<Task | { status: number; error: string }> {
  const task = await getTask(accountId, taskId);
  if (!task) return { status: 404, error: "Not found" };
  const g = task.github;
  if (!g?.repo || !g.issue) return { status: 400, error: "This task isn't linked to a GitHub issue." };
  if (!task.boardId) return { status: 400, error: "Put this task on a board with a routine first." };
  const r = await pool().query<{ repo: string; fire_url: string; token: string; prompt: string }>(
    `select repo, fire_url, token, prompt from cb_routines where board_id = $2 and ${MEMBER}`, [accountId, task.boardId]);
  const routine = r.rows[0];
  if (!routine || routine.repo.toLowerCase() !== g.repo.toLowerCase())
    return { status: 400, error: `No routine for ${g.repo} on this board. Add one on the Sessions page.` };
  const token = unseal(routine.token);
  if (!token || !FIRE_URL.test(routine.fire_url)) return { status: 400, error: "The routine's token can't be read. Paste it again." };

  // Notes that are just the issue's description aren't repeated: the session reads the issue.
  const notes = g.bodyHash && bodyHash(task.notes) === g.bodyHash ? "" : task.notes;
  let res: Response;
  try {
    res = await fetch(routine.fire_url, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "anthropic-version": "2026-10-21", "Content-Type": "application/json" },
      body: JSON.stringify({ text: firePrompt(g.repo, g.issue, task.title, routine.prompt, notes) }),
      signal: AbortSignal.timeout(20_000),
      redirect: "error",
    });
  } catch {
    return { status: 502, error: "Couldn't reach Claude Code." };
  }
  if (res.status === 429) return { status: 429, error: "This routine hit its limit (30 an hour). Try later." };
  if (res.status === 401 || res.status === 403) return { status: 400, error: "Claude Code refused the routine token. Paste it again." };
  if (!res.ok) return { status: 502, error: `Claude Code answered ${res.status}.` };
  const fired = fireResult(await res.json().catch(() => null));
  if (!fired) return { status: 502, error: "Claude Code started nothing we could read." };

  await pool().query(
    `insert into cb_code_sessions (id, account_id, board_id, task_id, repo, issue, session_id, url) values ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [randomUUID(), accountId, task.boardId, task.id, g.repo, g.issue, fired.sessionId, fired.url],
  );
  if (task.status !== "todo") return task;
  const moved = await updateTask(accountId, task.id, { status: "doing" });
  if (moved) await afterTaskChange(accountId, moved, "updated");
  return moved ?? task;
}

// ---- GitHub status ----------------------------------------------------------------

async function gh<T>(token: string, path: string): Promise<T | null> {
  const res = await fetch(`https://api.github.com${path}`, { headers: headers(token), signal: AbortSignal.timeout(15_000) }).catch(() => null);
  return res?.ok ? ((await res.json()) as T) : null;
}

const REPO = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;

/** Finds the PR for the task's issue and fills pr, state, draft, ci, review. Unchanged when there's nothing to read. */
export async function refreshTaskGithub(accountId: string, task: Task): Promise<Task> {
  const g = task.github;
  if (!g?.repo || !g.issue || !REPO.test(g.repo)) return task;
  const token = await githubToken(accountId);
  if (!token) return task;
  // ponytail: the 100 most recently updated PRs; a PR for an old issue buried deeper is missed.
  const pulls = await gh<GhPull[]>(token, `/repos/${g.repo}/pulls?state=all&sort=updated&direction=desc&per_page=100`);
  if (!pulls) return task;
  const pr = pickPr(pulls, g.issue);
  let next: TaskGithub;
  if (pr) {
    const [runs, combined, reviews] = await Promise.all([
      gh<{ check_runs: GhCheckRun[] }>(token, `/repos/${g.repo}/commits/${pr.head.sha}/check-runs?per_page=100`),
      gh<GhCombined>(token, `/repos/${g.repo}/commits/${pr.head.sha}/status`),
      gh<GhReview[]>(token, `/repos/${g.repo}/pulls/${pr.number}/reviews?per_page=100`),
    ]);
    next = {
      repo: g.repo, issue: g.issue, pr: pr.number,
      state: pr.merged_at ? "merged" : pr.state,
      draft: !!pr.draft,
      ci: ciOf(runs?.check_runs ?? [], combined),
      review: reviewOf(reviews ?? []),
      url: pr.html_url,
    };
  } else {
    const issue = await gh<{ state: "open" | "closed"; html_url: string }>(token, `/repos/${g.repo}/issues/${g.issue}`);
    next = { repo: g.repo, issue: g.issue, ...(issue ? { state: issue.state, url: issue.html_url } : { url: g.url }) };
  }
  next.bodyHash = g.bodyHash;
  next.links = g.links;
  next.closed = g.closed;
  for (const k of Object.keys(next) as (keyof TaskGithub)[]) if (next[k] === undefined) delete next[k];
  if (JSON.stringify(next) === JSON.stringify(g)) return task;
  return (await updateTask(accountId, task.id, { github: next })) ?? task;
}

// ---- the Sessions page --------------------------------------------------------------

export type SessionRow = {
  id: string; boardId: string | null; repo: string | null; issue: number | null; sessionId: string; url: string; createdAt: string;
  task: { id: string; title: string; status: string; github: TaskGithub | null } | null;
};

/** Sessions on the account's boards (or its own), newest first. `only` narrows to one board's, or one task's (a task's own board). */
export async function listSessions(accountId: string, limit = 200, only?: { boardId?: string; taskId?: string }): Promise<SessionRow[]> {
  const r = await pool().query<{
    id: string; board_id: string | null; repo: string | null; issue: number | null; session_id: string; url: string; created_at: Date;
    task_id: string | null; title: string | null; status: string | null; github: TaskGithub | null;
  }>(
    `select s.id, s.board_id, s.repo, s.issue, s.session_id, s.url, s.created_at, t.id as task_id, t.title, t.status, t.github
     from cb_code_sessions s left join cb_tasks t on t.id = s.task_id
     where (s.account_id = $1 or s.board_id in (select board_id from cb_board_members where account_id = $1))
       and ($3::text is null or s.task_id = $3) and ($4::text is null or s.board_id = $4)
     order by s.created_at desc limit $2`,
    [accountId, limit, only?.taskId ?? null, only?.taskId ? null : only?.boardId ?? null],
  );
  return r.rows.map((x) => ({
    id: x.id, boardId: x.board_id, repo: x.repo, issue: x.issue, sessionId: x.session_id, url: x.url, createdAt: x.created_at.toISOString(),
    task: x.task_id ? { id: x.task_id, title: x.title ?? "", status: x.status ?? "todo", github: x.github } : null,
  }));
}

/** Re-reads GitHub for the tasks behind the newest sessions. */
export async function refreshSessions(accountId: string, max = 25): Promise<void> {
  const ids = [...new Set((await listSessions(accountId)).flatMap((s) => (s.task ? [s.task.id] : [])))].slice(0, max);
  for (const id of ids) {
    const t = await getTask(accountId, id);
    if (t) await refreshTaskGithub(accountId, t);
  }
}
