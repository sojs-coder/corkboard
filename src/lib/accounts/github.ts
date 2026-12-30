import { createHash, randomUUID } from "node:crypto";
import { canStoreTokens, seal, unseal } from "./secrets";
export { canStoreTokens };
import type { BoardStore } from "../store/types";
import type { Item } from "../types";
import { placeNew } from "../mcp/board";
import { followGithub, layoutPins, slotAt } from "../pins";
import { BoardDbStore } from "../store/account";
import { pool } from "./db";
import { createTask, listTasks, updateTask, type TaskInput } from "./sheets";
import { afterTaskChange } from "./taskHooks";
import { fedIssues, withIssueLock } from "./feeds/schema";
import { MAX_NOTES, type Task } from "../sheets";

/**
 * GitHub sync. Each board lists repos ("owner/repo": every open issue and
 * PR), orgs ("org": open issues and PRs, drafts included, that you opened or
 * are assigned, and PRs waiting on your review) or "@me" (the same, across
 * all of GitHub). Each account keeps its own token, sealed with SECRETS_KEY.
 */

const MAX_TARGETS = 20;
const TARGET = /^@me$|^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})(?:\/[A-Za-z0-9._-]{1,100})?$/;
const ISSUE_URL = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/(?:issues|pull)\/(\d+)$/i;

/** One repo or org per entry (or per line), GitHub URLs accepted. Null if any entry is bad. */
export function cleanTargets(input: unknown): string[] | null {
  const raw = Array.isArray(input) ? input : typeof input === "string" ? input.split(/[\n,]/) : null;
  if (!raw) return null;
  const out: string[] = [];
  for (const v of raw) {
    if (typeof v !== "string") return null;
    const t = v.trim().replace(/^(https?:\/\/)?(www\.)?github\.com\//i, "").replace(/\/+$/, "").replace(/\.git$/i, "");
    if (!t) continue;
    if (!TARGET.test(t)) return null;
    if (!out.some((o) => o.toLowerCase() === t.toLowerCase())) out.push(t);
  }
  return out.length <= MAX_TARGETS ? out : null;
}

// ---- tokens -------------------------------------------------------------

export async function githubAccount(accountId: string): Promise<{ login: string } | null> {
  const r = await pool().query<{ github_login: string | null }>("select github_login from cb_accounts where id = $1", [accountId]);
  const login = r.rows[0]?.github_login;
  return login ? { login } : null;
}

export async function githubToken(accountId: string): Promise<string | null> {
  const r = await pool().query<{ github_token: string | null }>("select github_token from cb_accounts where id = $1", [accountId]);
  const sealed = r.rows[0]?.github_token;
  return sealed ? unseal(sealed) : null;
}

/** Checks the token with GitHub, then saves it. Null token removes it. Returns the GitHub login. */
export async function setGithubToken(accountId: string, token: string | null): Promise<{ login: string } | null | "invalid"> {
  if (!token) {
    await pool().query("update cb_accounts set github_token = null, github_login = null where id = $1", [accountId]);
    return null;
  }
  const res = await fetch("https://api.github.com/user", { headers: headers(token) });
  if (!res.ok) return "invalid";
  const { login } = (await res.json()) as { login: string };
  await pool().query("update cb_accounts set github_token = $2, github_login = $3 where id = $1", [accountId, seal(token), login]);
  return { login };
}

// ---- board targets ------------------------------------------------------

export async function boardTargets(boardId: string): Promise<string[]> {
  const r = await pool().query<{ github: string[] }>("select github from cb_boards where id = $1", [boardId]);
  return r.rows[0]?.github ?? [];
}

/** Owner only. False if not the owner or no such board. */
export async function setBoardTargets(accountId: string, boardId: string, targets: string[]): Promise<boolean> {
  const r = await pool().query(
    `update cb_boards set github = $3 where id = $2 and exists
       (select 1 from cb_board_members o where o.board_id = $2 and o.account_id = $1 and o.role = 'owner')`,
    [accountId, boardId, targets],
  );
  return (r.rowCount ?? 0) > 0;
}

// ---- sync ---------------------------------------------------------------

export const headers = (token: string) => ({
  Authorization: `Bearer ${token}`,
  Accept: "application/vnd.github+json",
  "User-Agent": "corkboard",
});

type Found = { url: string; title: string; number: number; draft?: boolean; body: string };
export type SyncResult = { added: number; updated: number; closed: number; warnings: string[] };

type Issue = { itemId: string; repo: string; pr: boolean; n: number; title: string; url: string; draft?: boolean; body: string };

const refKey = (repo: string, n: number | string) => `${repo.toLowerCase()}#${n}`;
/** A description as notes: no template comments, plain newlines, within the notes limit. */
const cleanBody = (b: string | null | undefined) => (b ?? "").replace(/\r\n?/g, "\n").replace(/<!--[\s\S]*?-->/g, "").trim().slice(0, MAX_NOTES).trim();
export const bodyHash = (s: string) => createHash("sha256").update(s.trim()).digest("base64url").slice(0, 16);

/** Issues and PRs a text mentions (#12, owner/repo#12 or a GitHub URL) as "owner/repo#n"; closing: only "Closes #12" and the like. */
function mentions(text: string, repo: string, closing = false): string[] {
  const ref = String.raw`(?:https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(?:issues|pull)\/(\d+)|([\w.-]+\/[\w.-]+)?#(\d+))\b`;
  const re = new RegExp((closing ? String.raw`\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s+` : String.raw`(?<![\w/&.-])`) + ref, "gi");
  return [...new Set([...text.matchAll(re)].map((m) => refKey(m[1] ?? m[3] ?? repo, m[2] ?? m[4])))];
}

const linkText = (f: Found) => `#${f.number} ${f.title}\n${f.url}`;

/** Whether an issue URL belongs to one of the targets. */
export function inTargets(url: string, targets: string[]): boolean {
  const m = ISSUE_URL.exec(url);
  if (!m) return false;
  const repo = `${m[1]}/${m[2]}`.toLowerCase();
  return targets.some((t) => t === "@me" || (t.includes("/") ? t.toLowerCase() === repo : t.toLowerCase() === m[1].toLowerCase()));
}

/**
 * Pulls the targets' open issues and PRs onto the board as link items:
 * new ones are pinned, renamed ones updated, and pinned ones that have
 * since closed are marked closed (never removed).
 */
/** With boardId, every pinned issue also gets a task tracking it (see ensureIssueTasks). */
export async function syncBoard(accountId: string, store: BoardStore, targets: string[], boardId?: string): Promise<SyncResult | "no-token" | "bad-token"> {
  const token = await githubToken(accountId);
  if (!token) return "no-token";
  const h = headers(token);
  const me = await fetch("https://api.github.com/user", { headers: h });
  if (!me.ok) return "bad-token";
  const { login } = (await me.json()) as { login: string };

  const found = new Map<string, Found>();
  const warnings: string[] = [];
  for (const t of targets) {
    // Everything you opened (issues and PRs, drafts too), is assigned to you, or waits on your review.
    const mine = (scope: string) => [`is:open ${scope}author:${login}`, `is:open ${scope}assignee:${login}`, `is:open is:pr ${scope}review-requested:${login}`];
    const queries = t === "@me" ? mine("") : t.includes("/") ? [`is:open repo:${t}`] : mine(`org:${t} `);
    for (const q of queries) {
      // ponytail: first 100 results per query; page when a repo has more open issues than that.
      const res = await fetch(`https://api.github.com/search/issues?per_page=100&q=${encodeURIComponent(q)}`, { headers: h });
      if (!res.ok) {
        if (!warnings.includes(t)) warnings.push(t);
        continue;
      }
      for (const it of ((await res.json()) as { items?: { html_url: string; title: string; number: number; draft?: boolean; body?: string | null }[] }).items ?? [])
        found.set(it.html_url.toLowerCase(), { url: it.html_url, title: it.title, number: it.number, draft: it.draft, body: cleanBody(it.body) });
    }
  }

  const board = await store.getBoard();
  const pinned = new Map<string, Item>();
  for (const i of board.items) {
    const url = i.kind === "link" ? /https:\/\/github\.com\/\S+/i.exec(i.text)?.[0] : undefined;
    if (url && ISSUE_URL.test(url)) pinned.set(url.toLowerCase(), i);
  }

  const now = new Date().toISOString();
  let added = 0, updated = 0, closed = 0;
  for (const [key, f] of found) {
    const ex = pinned.get(key);
    if (!ex) {
      const placed = placeNew(board, randomUUID(), { kind: "link", text: linkText(f) });
      const item: Item = { ...placed, slot: slotAt(placed.x, placed.y), updatedAt: now };
      await store.putItem(item);
      board.items.push(item);
      pinned.set(key, item);
      added++;
    } else if (ex.text !== linkText(f) || ex.closed) {
      await store.patchItem(ex.id, { text: linkText(f), closed: false, updatedAt: now });
      Object.assign(ex, { text: linkText(f), closed: false });
      updated++;
    }
  }
  // Pinned issues that dropped out of the open list: ask GitHub whether they closed.
  let checks = 0;
  for (const [key, ex] of pinned) {
    if (found.has(key) || ex.closed || !inTargets(key, targets) || checks++ >= 50) continue;
    const [, owner, repo, n] = ISSUE_URL.exec(key)!;
    const res = await fetch(`https://api.github.com/repos/${owner}/${repo}/issues/${n}`, { headers: h });
    if (res.ok && ((await res.json()) as { state: string }).state === "closed") {
      await store.patchItem(ex.id, { closed: true, updatedAt: now });
      ex.closed = true;
      closed++;
    }
  }
  // Open pins in one block, newest first; closed ones leave the cork.
  const num = (url: string) => Number(ISSUE_URL.exec(url)![3]);
  const mine = [...pinned].filter(([key]) => inTargets(key, targets)).sort(([a], [b]) => num(b) - num(a) || a.localeCompare(b)).map(([, i]) => i);
  for (const [id, pos] of layoutPins(board.items, board.links, mine)) await store.patchItem(id, pos);
  if (boardId) {
    const issues = board.items.flatMap((i) => {
      const url = i.kind === "link" ? /https:\/\/github\.com\/\S+/i.exec(i.text)?.[0] : undefined;
      const m = url ? /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/(issues|pull)\/(\d+)$/i.exec(url) : null;
      const f = m && found.get(url!.toLowerCase());
      if (!f) return [];
      return [{ itemId: i.id, repo: `${m[1]}/${m[2]}`, pr: m[3].toLowerCase() === "pull", n: Number(m[4]), title: f.title, url: url!, draft: f.draft, body: f.body }];
    });
    const tasks = await ensureIssueTasks(accountId, boardId, issues);
    // Every GitHub pin on the board, closed ones too, by "owner/repo#n".
    const pins = new Map<string, string>();
    for (const i of board.items) {
      const url = i.kind === "link" ? /https:\/\/github\.com\/\S+/i.exec(i.text)?.[0] : undefined;
      const m = url ? ISSUE_URL.exec(url) : null;
      if (m) pins.set(refKey(`${m[1]}/${m[2]}`, m[3]), i.id);
    }
    await describeAndLink(accountId, tasks, issues, pins);

    // Tasks follow their issue or PR: closed there, done here.
    const open = new Set([...found.keys()].flatMap((url) => { const m = ISSUE_URL.exec(url); return m ? [refKey(`${m[1]}/${m[2]}`, m[3])] : []; }));
    const shut = new Set(board.items.filter((i) => i.closed).map((i) => i.id));
    for (const t of await listTasks(accountId, { boardId })) {
      const g = t.github, n = g?.issue ?? g?.pr;
      if (!g || !n || !inTargets(`https://github.com/${g.repo}/issues/${n}`, targets)) continue;
      const ref = refKey(g.repo, n), pin = pins.get(ref);
      let isClosed = !open.has(ref) && !!pin && shut.has(pin);
      if (!open.has(ref) && !isClosed) {
        // Its pin was deleted: ask GitHub, unless that's already been answered. Any doubt leaves the task alone.
        if (pin || g.closed || checks++ >= 50) continue;
        const res = await fetch(`https://api.github.com/repos/${g.repo}/issues/${n}`, { headers: h });
        if (!res.ok || ((await res.json()) as { state: string }).state !== "closed") continue;
        isClosed = true;
      }
      const patch = followGithub(t, isClosed);
      const saved = patch && (await updateTask(accountId, t.id, patch));
      // The Google Tasks copy has to follow too.
      if (saved && saved.status !== t.status) await afterTaskChange(accountId, saved, "updated");
    }
  }
  return { added, updated, closed, warnings };
}

/** One task per pinned open issue or PR: reuses a board task already tracking it (attaching the pin), else makes one. */
async function ensureIssueTasks(accountId: string, boardId: string, issues: Issue[]): Promise<Task[]> {
  if (!issues.length) return [];
  return withIssueLock(accountId, () => trackIssues(accountId, boardId, issues));
}

async function trackIssues(accountId: string, boardId: string, issues: Issue[]): Promise<Task[]> {
  const tasks = await listTasks(accountId, { boardId });
  // A data feed already made these: not tracked twice, and not brought back once deleted.
  const fed = await fedIssues(accountId);
  for (const it of issues) {
    const ex = tasks.find((t) => (it.pr ? t.github?.pr : t.github?.issue) === it.n && t.github!.repo.toLowerCase() === it.repo.toLowerCase());
    if (!ex && !it.pr && fed.has(refKey(it.repo, it.n))) continue;
    if (!ex) {
      const github = it.pr ? { repo: it.repo, pr: it.n, url: it.url, draft: !!it.draft, state: "open" as const } : { repo: it.repo, issue: it.n, url: it.url };
      const t = await createTask(accountId, { boardId, itemId: it.itemId, title: `${it.pr ? "PR " : ""}#${it.n} ${it.title}`.slice(0, 500), src: "github", github });
      if (t) tasks.push(t);
    } else if (!ex.itemId) {
      await updateTask(accountId, ex.id, { itemId: it.itemId });
    } else if (it.pr && ex.github && ex.github.draft !== !!it.draft) {
      ex.github = { ...ex.github, draft: !!it.draft };
      await updateTask(accountId, ex.id, { github: ex.github });
    }
  }
  return tasks;
}

/** A task's description from GitHub, and links to the issues behind the PRs it mentions. */
async function describeAndLink(accountId: string, tasks: Task[], issues: Issue[], pins: Map<string, string>) {
  // The issue behind a PR: the one its task tracks, else the one its description closes. Else the PR itself.
  const issueOf = new Map<string, string>();
  for (const it of issues) {
    const closes = it.pr ? mentions(it.body, it.repo, true)[0] : undefined;
    if (closes) issueOf.set(refKey(it.repo, it.n), closes);
  }
  for (const t of tasks) if (t.github?.pr && t.github.issue) issueOf.set(refKey(t.github.repo, t.github.pr), refKey(t.github.repo, t.github.issue));
  const pinOf = (ref: string) => pins.get(issueOf.get(ref) ?? "") ?? pins.get(ref);

  const col = `gh-links-${accountId}`; // a fixed id, so renaming the column doesn't make a second one
  for (const t of tasks) {
    const g = t.github;
    if (!g) continue;
    const own = [g.pr, g.issue].flatMap((n) => (n ? [refKey(g.repo, n)] : []));
    // A task can track an issue and its PR: the PR's description wins, both count for mentions.
    const src = own.flatMap((k) => issues.filter((i) => refKey(i.repo, i.n) === k));
    if (!src.length) continue;
    const patch: TaskInput = {};
    let next = g;

    const body = src.find((i) => i.body)?.body ?? "";
    const hash = bodyHash(body);
    if (hash !== g.bodyHash && (g.bodyHash ? bodyHash(t.notes) === g.bodyHash : !t.notes.trim())) {
      if (body !== t.notes) patch.notes = body;
      next = { ...next, bodyHash: hash };
    }

    const mine = new Set(own.map((k) => pins.get(k)));
    const want = [...new Set(src.flatMap((i) => mentions(`${i.title}\n${i.body}`, i.repo)).map(pinOf))].filter((id): id is string => !!id && !mine.has(id));
    const had = g.links?.[col] ?? [];
    const add = want.filter((id) => !had.includes(id));
    const drop = had.filter((id) => !want.includes(id));
    if (add.length || drop.length) {
      if (add.length)
        await pool().query(
          `insert into cb_columns (id, scope, account_id, name, type, position)
           values ($1, 'tasks', $2, 'Linked PRs', 'relation', (select coalesce(max(position), 0) + 1 from cb_columns where scope = 'tasks' and account_id = $2))
           on conflict (id) do nothing`, [col, accountId]);
      const cur = Array.isArray(t.fields[col]) ? (t.fields[col] as string[]) : [];
      const now = [...new Set([...cur.filter((id) => !drop.includes(id)), ...add])];
      patch.fields = { [col]: now.length ? now : null };
      next = { ...next, links: { ...g.links, [col]: want } };
    }

    if (next === g) continue;
    const saved = await updateTask(accountId, t.id, { ...patch, github: next });
    // The Google Tasks copy has to follow, or its old notes would come back on the next pull.
    if (saved && patch.notes !== undefined) await afterTaskChange(accountId, saved, "updated");
  }
}

export type PullPin = { repo: string; n: number; title: string; url: string; closed: boolean };

/**
 * Every PR the sync has pinned on the account's boards, newest number first,
 * once each. The pin, not the task, is what the sync marks closed.
 */
export async function pulledPrs(accountId: string): Promise<PullPin[]> {
  const r = await pool().query<{ text: string; closed: boolean; github: string[] }>(
    `select i.data->>'text' as text, coalesce(i.data->>'closed', '') = 'true' as closed, b.github
     from cb_items i join cb_boards b on b.id = i.board_id join cb_board_members m on m.board_id = b.id
     where m.account_id = $1 and cardinality(b.github) > 0 and i.data->>'kind' = 'link' and i.data->>'text' ~* 'https://github\\.com/[^/]+/[^/]+/pull/'`,
    [accountId],
  );
  const out = new Map<string, PullPin>();
  for (const x of r.rows) {
    const url = /https:\/\/github\.com\/\S+/i.exec(x.text)?.[0] ?? "";
    const m = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)$/i.exec(url);
    if (!m || !inTargets(url, x.github)) continue;
    const key = url.toLowerCase();
    // Two boards can pin one PR; if either saw it close, it's closed.
    const closed = x.closed || !!out.get(key)?.closed;
    out.set(key, { repo: m[1], n: Number(m[2]), title: x.text.split("\n")[0].replace(/^#\d+\s+/, ""), url, closed });
  }
  return [...out.values()].sort((a, b) => a.repo.localeCompare(b.repo) || b.n - a.n);
}

// ---- background -----------------------------------------------------------

/**
 * Syncs every board that lists GitHub targets every 10 minutes, with the token
 * of a member who has one (the owner first). Safe to call twice (dev HMR).
 */
export function startGithubSync(): void {
  const g = globalThis as { __cbGithubSync?: boolean };
  if (g.__cbGithubSync) return;
  g.__cbGithubSync = true;
  const tick = async () => {
    try {
      const r = await pool().query<{ board_id: string; account_id: string; github: string[] }>(
        `select distinct on (b.id) b.id as board_id, m.account_id, b.github from cb_boards b
           join cb_board_members m on m.board_id = b.id join cb_accounts a on a.id = m.account_id
         where cardinality(b.github) > 0 and a.github_token is not null
         order by b.id, (m.role = 'owner') desc`);
      for (const x of r.rows) {
        const out = await syncBoard(x.account_id, new BoardDbStore(pool(), x.board_id), x.github, x.board_id).catch((err) => (err as Error).message);
        if (typeof out === "string") console.error(`github sync ${x.board_id}: ${out}`);
      }
    } catch (err) {
      console.error("github sync:", (err as Error).message);
    }
  };
  setTimeout(tick, 30_000).unref?.();
  setInterval(tick, 10 * 60_000).unref?.();
}

// Self-check: GITHUB_SELFCHECK=1 npx vite-node src/lib/accounts/github.ts
if (process.env.GITHUB_SELFCHECK) {
  const eq = (a: unknown, b: unknown) => {
    if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${JSON.stringify(a)} != ${JSON.stringify(b)}`);
  };
  eq(cleanTargets("https://github.com/MeadowCognition/meadow.git\nSignalor\n signalor \n"), ["MeadowCognition/meadow", "Signalor"]);
  eq(cleanTargets("bad org!"), null);
  eq(cleanTargets("@me\nsignalor"), ["@me", "signalor"]);
  eq(inTargets("https://github.com/anyone/thing/pull/2", ["@me"]), true);
  eq(inTargets("https://github.com/meadowcognition/meadow/issues/4", ["MeadowCognition/meadow"]), true);
  eq(inTargets("https://github.com/Signalor/web/pull/9", ["signalor"]), true);
  eq(inTargets("https://github.com/Other/web/pull/9", ["signalor"]), false);
  eq(mentions("After #12, o/r#3 and https://github.com/O/Web/pull/9. Not a&#39;s, x#4 or #5abc; #12 again", "A/b"), ["a/b#12", "o/r#3", "o/web#9"]);
  eq(mentions("See #1. Fixes: #2, closes o/r#3", "a/b", true), ["a/b#2", "o/r#3"]);
  eq(cleanBody("<!-- template\r\n -->\r\nHi\r\nthere "), "Hi\nthere");
  eq(cleanBody(null), "");
  process.env.SECRETS_KEY = "x".repeat(32);
  eq(unseal(seal("ghp_test")), "ghp_test");
  console.log("github self-check ok");
}
