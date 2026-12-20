// Claude Code sessions: pure helpers shared by client and server. There's no
// API for a session's status, so it's read off GitHub: the PR that closes the
// task's issue, its CI and its reviews.
import type { TaskGithub } from "./sheets";

export const FIRE_URL = /^https:\/\/api\.anthropic\.com\/v1\/claude_code\/routines\/[A-Za-z0-9_-]{1,128}\/fire$/;

export type SessionGroup = "running" | "review" | "done";

/** Running: no PR yet or a draft. Needs review: open, not draft. Done: merged or closed. */
export function groupOf(g: TaskGithub | null | undefined): SessionGroup {
  if (g?.state === "merged" || g?.state === "closed") return "done";
  if (!g?.pr || g.draft) return "running";
  return "review";
}

export type GhPull = {
  number: number;
  title: string;
  body: string | null;
  state: "open" | "closed";
  draft?: boolean;
  merged_at: string | null;
  html_url: string;
  updated_at: string;
  head: { ref: string; sha: string };
};

/** Whether a PR claims an issue: a closing keyword ("Closes #12") or a claude/ branch carrying the number. */
export function prClosesIssue(pr: Pick<GhPull, "title" | "body" | "head">, issue: number): boolean {
  const n = String(issue);
  const closing = new RegExp(`\\b(close[sd]?|fix(e[sd])?|resolve[sd]?)\\s*:?\\s+(?:[\\w.-]+\\/[\\w.-]+)?#${n}(?!\\d)`, "i");
  if (closing.test(`${pr.title}\n${pr.body ?? ""}`)) return true;
  const ref = pr.head.ref.toLowerCase();
  if (new RegExp(`(^|[/_-])issue-?${n}(?!\\d)`).test(ref)) return true;
  return ref.startsWith("claude/") && new RegExp(`(^|[/_-])${n}($|[/_-])`).test(ref.slice(7));
}

/** The PR for an issue: open ones first, then merged, then closed; newest within each. */
export function pickPr(pulls: GhPull[], issue: number): GhPull | null {
  const rank = (p: GhPull) => (p.state === "open" ? 0 : p.merged_at ? 1 : 2);
  return pulls.filter((p) => prClosesIssue(p, issue)).sort((a, b) => rank(a) - rank(b) || b.updated_at.localeCompare(a.updated_at))[0] ?? null;
}

export type GhCheckRun = { status: string; conclusion: string | null };
export type GhCombined = { state: string; total_count: number };

/** CI from check runs plus legacy commit statuses. Undefined when there's none. */
export function ciOf(runs: GhCheckRun[], combined: GhCombined | null): TaskGithub["ci"] {
  const states: ("passing" | "failing" | "running")[] = runs.map((r) =>
    r.status !== "completed" ? "running"
    : ["failure", "timed_out", "cancelled", "action_required", "startup_failure"].includes(r.conclusion ?? "") ? "failing"
    : "passing");
  if (combined && combined.total_count > 0)
    states.push(combined.state === "success" ? "passing" : combined.state === "pending" ? "running" : "failing");
  if (!states.length) return undefined;
  return states.includes("failing") ? "failing" : states.includes("running") ? "running" : "passing";
}

export type GhReview = { user: { login: string } | null; state: string; submitted_at?: string };

/** Like GraphQL's reviewDecision: each reviewer's latest verdict counts. */
export function reviewOf(reviews: GhReview[]): string | undefined {
  const latest = new Map<string, string>();
  for (const r of reviews) {
    if (!r.user || !["APPROVED", "CHANGES_REQUESTED", "DISMISSED"].includes(r.state)) continue;
    latest.set(r.user.login, r.state);
  }
  const v = [...latest.values()];
  if (v.includes("CHANGES_REQUESTED")) return "changes requested";
  if (v.includes("APPROVED")) return "approved";
  return reviews.length ? "commented" : undefined;
}

/** A routine fire's answer, read defensively. The link only ever points at claude.ai. */
export function fireResult(body: unknown): { sessionId: string; url: string } | null {
  if (!body || typeof body !== "object") return null;
  const o = body as Record<string, unknown>;
  const s = (o.session && typeof o.session === "object" ? o.session : {}) as Record<string, unknown>;
  const str = (...v: unknown[]) => v.find((x): x is string => typeof x === "string" && x.length > 0 && x.length < 500);
  const sessionId = str(o.session_id, o.sessionId, s.id, o.id);
  if (!sessionId || !/^[A-Za-z0-9_-]+$/.test(sessionId)) return null;
  const given = str(o.url, o.session_url, o.sessionUrl, s.url);
  const url = given && /^https:\/\/claude\.ai\//.test(given) ? given : `https://claude.ai/code/${sessionId}`;
  return { sessionId, url };
}

/** The run's text: the issue, then the board's standing prompt, then the task's description. */
export const firePrompt = (repo: string, issue: number, title: string, boardPrompt = "", notes = "") =>
  [`Work on ${repo}#${issue}: ${title}. Read the issue, implement it on a branch named claude/issue-${issue}, open a draft PR that says 'Closes #${issue}'.`,
    boardPrompt.trim(), notes.trim() && `Notes on this task:\n${notes.trim()}`].filter(Boolean).join("\n\n");

// Self-check: CODE_SESSIONS_SELFCHECK=1 npx vite-node src/lib/codeSessions.ts
if (typeof process !== "undefined" && process.env?.CODE_SESSIONS_SELFCHECK) {
  const assert = (c: boolean, m: string) => { if (!c) throw new Error(m); };
  const pr = (o: Partial<GhPull>): GhPull => ({
    number: 1, title: "", body: "", state: "open", draft: false, merged_at: null, html_url: "", updated_at: "2026-01-01",
    head: { ref: "main", sha: "x" }, ...o,
  });
  assert(prClosesIssue(pr({ body: "Closes #12" }), 12), "closes");
  assert(prClosesIssue(pr({ body: "fixes: owner/repo#12." }), 12), "fixes cross-repo");
  assert(!prClosesIssue(pr({ body: "Closes #123" }), 12), "no prefix match");
  assert(!prClosesIssue(pr({ body: "see #12" }), 12), "mention only");
  assert(prClosesIssue(pr({ head: { ref: "claude/issue-12", sha: "x" } }), 12), "branch issue-n");
  assert(prClosesIssue(pr({ head: { ref: "claude/12-fix-login", sha: "x" } }), 12), "claude branch number");
  assert(!prClosesIssue(pr({ head: { ref: "claude/issue-120", sha: "x" } }), 12), "branch prefix");
  assert(!prClosesIssue(pr({ head: { ref: "feature/12-x", sha: "x" } }), 12), "non-claude branch");
  const picked = pickPr([
    pr({ number: 2, body: "Closes #5", state: "closed", updated_at: "2026-03-01" }),
    pr({ number: 3, body: "Closes #5", state: "closed", merged_at: "2026-02-01", updated_at: "2026-02-01" }),
    pr({ number: 4, body: "unrelated" }),
  ], 5);
  assert(picked?.number === 3, "merged beats closed");
  assert(pickPr([pr({ number: 9, head: { ref: "claude/issue-5", sha: "x" } }), picked!], 5)?.number === 9, "open first");
  assert(ciOf([], null) === undefined, "no ci");
  assert(ciOf([{ status: "completed", conclusion: "success" }, { status: "completed", conclusion: "skipped" }], null) === "passing", "pass");
  assert(ciOf([{ status: "in_progress", conclusion: null }], { state: "success", total_count: 1 }) === "running", "running");
  assert(ciOf([{ status: "in_progress", conclusion: null }, { status: "completed", conclusion: "failure" }], null) === "failing", "fail wins");
  assert(ciOf([], { state: "pending", total_count: 0 }) === undefined, "empty combined");
  const u = (login: string) => ({ login });
  assert(reviewOf([{ user: u("a"), state: "CHANGES_REQUESTED" }, { user: u("a"), state: "APPROVED" }]) === "approved", "latest per user");
  assert(reviewOf([{ user: u("a"), state: "APPROVED" }, { user: u("b"), state: "CHANGES_REQUESTED" }]) === "changes requested", "changes");
  assert(reviewOf([]) === undefined, "no reviews");
  assert(groupOf(null) === "running" && groupOf({ repo: "a/b", issue: 1 }) === "running", "no pr runs");
  assert(groupOf({ repo: "a/b", pr: 2, state: "open", draft: true }) === "running", "draft runs");
  assert(groupOf({ repo: "a/b", pr: 2, state: "open" }) === "review", "open review");
  assert(groupOf({ repo: "a/b", pr: 2, state: "merged" }) === "done", "merged done");
  assert(groupOf({ repo: "a/b", issue: 1, state: "closed" }) === "done", "closed issue done");
  assert(fireResult({ session_id: "s_1", url: "https://claude.ai/code/s_1" })?.url === "https://claude.ai/code/s_1", "fire");
  assert(fireResult({ id: "abc", session_url: "https://evil.example/x" })?.url === "https://claude.ai/code/abc", "fire url pinned");
  assert(fireResult({ session: { id: "q" } })?.sessionId === "q", "nested");
  assert(firePrompt("o/r", 3, "T", " be brief ", "").endsWith("draft PR that says 'Closes #3'.\n\nbe brief"), "fire prompt board");
  assert(firePrompt("o/r", 3, "T", "", "use v2").endsWith("\n\nNotes on this task:\nuse v2"), "fire prompt notes");
  assert(fireResult({}) === null && fireResult({ id: "bad id" }) === null, "fire invalid");
  assert(FIRE_URL.test("https://api.anthropic.com/v1/claude_code/routines/rt_01Ab/fire"), "fire url ok");
  assert(!FIRE_URL.test("https://api.anthropic.com.evil/v1/claude_code/routines/x/fire"), "fire url host");
  assert(!FIRE_URL.test("http://api.anthropic.com/v1/claude_code/routines/x/fire"), "fire url scheme");
  console.log("code sessions self-check ok");
}
