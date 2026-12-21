import { randomUUID } from "node:crypto";
import { canStoreTokens, seal, unseal } from "./secrets";
export { canStoreTokens };
import type { BoardStore } from "../store/types";
import type { Item } from "../types";
import { placeNew } from "../mcp/board";
import { BoardDbStore } from "../store/account";
import { pool } from "./db";
import { createTask, listTasks, updateTask } from "./sheets";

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

type Found = { url: string; title: string; number: number; draft?: boolean };
export type SyncResult = { added: number; updated: number; closed: number; warnings: string[] };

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
      for (const it of ((await res.json()) as { items?: { html_url: string; title: string; number: number; draft?: boolean }[] }).items ?? [])
        found.set(it.html_url.toLowerCase(), { url: it.html_url, title: it.title, number: it.number, draft: it.draft });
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
      const item = { ...placeNew(board, randomUUID(), { kind: "link", text: linkText(f) }), updatedAt: now };
      await store.putItem(item);
      board.items.push(item);
      added++;
    } else if (ex.text !== linkText(f) || ex.closed) {
      await store.patchItem(ex.id, { text: linkText(f), closed: false, updatedAt: now });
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
      closed++;
    }
  }
  if (boardId) {
    const issues = board.items.flatMap((i) => {
      const url = i.kind === "link" ? /https:\/\/github\.com\/\S+/i.exec(i.text)?.[0] : undefined;
      const m = url ? /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/(issues|pull)\/(\d+)$/i.exec(url) : null;
      const f = m && found.get(url!.toLowerCase());
      if (!f) return [];
      return [{ itemId: i.id, repo: `${m[1]}/${m[2]}`, pr: m[3].toLowerCase() === "pull", n: Number(m[4]), title: f.title, url: url!, draft: f.draft }];
    });
    await ensureIssueTasks(accountId, boardId, issues);
  }
  return { added, updated, closed, warnings };
}

/** One task per pinned open issue or PR: reuses a board task already tracking it (attaching the pin), else makes one. */
async function ensureIssueTasks(accountId: string, boardId: string, issues: { itemId: string; repo: string; pr: boolean; n: number; title: string; url: string; draft?: boolean }[]) {
  if (!issues.length) return;
  const tasks = await listTasks(accountId, { boardId });
  for (const it of issues) {
    const ex = tasks.find((t) => (it.pr ? t.github?.pr : t.github?.issue) === it.n && t.github!.repo.toLowerCase() === it.repo.toLowerCase());
    if (!ex) {
      const github = it.pr ? { repo: it.repo, pr: it.n, url: it.url, draft: !!it.draft, state: "open" as const } : { repo: it.repo, issue: it.n, url: it.url };
      const t = await createTask(accountId, { boardId, itemId: it.itemId, title: `${it.pr ? "PR " : ""}#${it.n} ${it.title}`.slice(0, 500), src: "github", github });
      if (t) tasks.push(t);
    } else if (!ex.itemId) {
      await updateTask(accountId, ex.id, { itemId: it.itemId });
    } else if (it.pr && ex.github && ex.github.draft !== !!it.draft) {
      await updateTask(accountId, ex.id, { github: { ...ex.github, draft: !!it.draft } });
    }
  }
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
  process.env.SECRETS_KEY = "x".repeat(32);
  eq(unseal(seal("ghp_test")), "ghp_test");
  console.log("github self-check ok");
}
