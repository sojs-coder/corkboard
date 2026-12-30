import { z } from "zod";
import { pool } from "../db";
import { seal, unseal, canStoreTokens } from "../secrets";
import { githubToken } from "../github";
import { createTask, getTask, listTasks, updateTask } from "../sheets";
import { afterTaskChange } from "../taskHooks";
import { followGithub } from "../../pins";
import { draftTablesReady, tableDraftWritable, writeGrid } from "../tables";
import { ensureFeedTables, withIssueLock } from "./schema";
import { SOURCES, REPO, type Ctx } from "./sources";
import type { Task } from "../../sheets";

const id = z.uuid();
const source = z.enum(["github", "prices", "signalor"]);
export const addFeed = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("column"), source, table: id, label: z.string().trim().min(1).max(80), field: z.string().max(20),
    key: z.union([id, z.literal("name")]), market: z.enum(["crypto", "stock"]).optional(), repo: z.string().trim().max(140).optional(), secret: z.string().trim().max(200).optional() }),
  z.object({ kind: z.literal("rows"), source: z.literal("github"), table: id, repo: z.string().trim().regex(REPO) }),
]);

type Feed = { id: string; account_id: string; kind: "column" | "rows"; source: string; table_id: string; column_id: string | null;
  config: Record<string, string>; synced_at: Date | null; last_error: string | null };
export type FeedInfo = { id: string; kind: "column" | "rows"; source: string; label: string; syncedAt: string | null; error: string | null };

export const feedCatalog = () => Object.entries(SOURCES).map(([key, s]) => ({
  id: key, label: s.label, keyHint: s.keyHint, fields: Object.entries(s.fields).map(([f, label]) => ({ id: f, label })), secret: s.secret?.label ?? null, rows: !!s.rows,
}));

export async function listFeeds(account: string, table: string): Promise<FeedInfo[]> {
  await ensureFeedTables();
  const { rows } = await pool().query<Feed & { column_label: string | null }>(
    `select f.*, c.label as column_label from cb_feeds f left join cork_tables.columns c on c.id = f.column_id
     where f.account_id = $1 and f.table_id = $2 order by f.created_at, f.id`, [account, table]);
  return rows.map((f) => ({
    id: f.id, kind: f.kind, source: f.source, syncedAt: f.synced_at?.toISOString() ?? null, error: f.last_error,
    label: f.kind === "rows" ? `${f.config.repo} issues` : `${f.column_label} from ${SOURCES[f.source].label}`,
  }));
}

/** An error message for the person, or null on success. */
export async function createFeed(account: string, input: z.infer<typeof addFeed>): Promise<string | null> {
  await ensureFeedTables();
  const db = pool();
  if ((await db.query("select count(*)::int as n from cb_feeds where account_id = $1", [account])).rows[0].n >= 20) return "Remove a feed before adding another.";
  const table = (await db.query<{ slug: string }>("select slug from cork_tables.tables where id = $1 and account_id = $2", [input.table, account])).rows[0];
  if (!table) return "That table is not available.";
  let feed: Feed | undefined;
  if (input.kind === "rows") {
    if (table.slug !== "tasks") return "GitHub issues sync into the Tasks table.";
    if (!(await githubToken(account))) return "Connect GitHub on the Account page first.";
    feed = (await db.query<Feed>(
      `insert into cb_feeds (account_id, kind, source, table_id, config) select $1, 'rows', 'github', $2, $3::jsonb
       on conflict do nothing returning *`,
      [account, input.table, JSON.stringify({ repo: input.repo })])).rows[0];
    if (!feed) return "That repository is already synced.";
  } else {
    const s = SOURCES[input.source];
    if (!Object.hasOwn(s.fields, input.field)) return "Choose a value to show.";
    if (input.repo && !REPO.test(input.repo)) return "Enter the repository as owner/repo.";
    if (input.key !== "name" && !(await db.query("select 1 from cork_tables.columns where id = $1 and table_id = $2", [input.key, input.table])).rowCount
      && !(await db.query("select 1 from cork_tables.all_columns where id = $1 and table_id = $2", [input.key, input.table])).rowCount) return "Choose the column that holds the key.";
    if (s.secret && input.secret) {
      if (!s.secret.pattern.test(input.secret)) return "That doesn't look like a Signalor key.";
      if (!canStoreTokens()) return "This server can't store keys (SECRETS_KEY is not set).";
      await db.query(`insert into cb_feed_secrets (account_id, source, secret) values ($1, $2, $3)
        on conflict (account_id, source) do update set secret = excluded.secret`, [account, input.source, seal(input.secret)]);
    }
    if (input.source === "github" ? !(await githubToken(account)) : s.secret && !(await secretFor(account, input.source)))
      return input.source === "github" ? "Connect GitHub on the Account page first." : "Add a Signalor key.";
    const column = await writeGrid(account, { op: "column", table: input.table, label: input.label, type: "text", options: [] }) as { id: string } | undefined;
    if (!column) return "That column name is already in use.";
    const config = { field: input.field, key: input.key, ...(input.market ? { market: input.market } : {}), ...(input.repo ? { repo: input.repo } : {}) };
    feed = (await db.query<Feed>("insert into cb_feeds (account_id, kind, source, table_id, column_id, config) values ($1, 'column', $2, $3, $4, $5) returning *",
      [account, input.source, input.table, column.id, JSON.stringify(config)])).rows[0];
  }
  await runFeed(feed);
  return null;
}

/** Column feeds take their column and values with them; synced tasks stay. */
export async function removeFeed(account: string, feedId: string): Promise<boolean> {
  await ensureFeedTables();
  const feed = (await pool().query<Feed>("delete from cb_feeds where id = $1 and account_id = $2 returning *", [feedId, account])).rows[0];
  if (!feed) return false;
  if (feed.column_id)
    await pool().query("delete from cork_tables.columns c using cork_tables.tables t where c.id = $1 and t.id = c.table_id and t.account_id = $2", [feed.column_id, account]);
  return true;
}

export async function refreshFeed(account: string, feedId: string): Promise<boolean> {
  await ensureFeedTables();
  const feed = (await pool().query<Feed>("select * from cb_feeds where id = $1 and account_id = $2", [feedId, account])).rows[0];
  if (!feed) return false;
  await runFeed(feed);
  return true;
}

async function secretFor(account: string, src: string): Promise<string | null> {
  if (src === "github") return githubToken(account);
  const r = await pool().query<{ secret: string }>("select secret from cb_feed_secrets where account_id = $1 and source = $2", [account, src]);
  return r.rows[0] ? unseal(r.rows[0].secret) : null;
}

const running = new Map<string, Promise<void>>();
/** One run per feed at a time. Failures are recorded on the feed, never thrown. */
function runFeed(feed: Feed): Promise<void> {
  let p = running.get(feed.id);
  if (!p) {
    p = (async () => {
      const started = new Date();
      try {
        const ctx: Ctx = { fetch, secret: await secretFor(feed.account_id, feed.source), config: feed.config };
        const warning = feed.kind === "rows" ? await withIssueLock(feed.account_id, () => syncIssues(feed, ctx)) : await fillColumn(feed, ctx);
        // A rows feed only moves its cursor after a clean run, so nothing is skipped.
        await pool().query("update cb_feeds set synced_at = $2, last_error = $3 where id = $1", [feed.id, started, warning]);
      } catch (err) {
        await pool().query("update cb_feeds set last_error = $2 where id = $1", [feed.id, (err as Error).message.slice(0, 200)]);
      }
    })().finally(() => running.delete(feed.id));
    running.set(feed.id, p);
  }
  return p;
}

async function fillColumn(feed: Feed, ctx: Ctx): Promise<string | null> {
  const s = SOURCES[feed.source];
  const { key, field } = feed.config;
  const { rows } = await pool().query<{ id: string; raw: string | null }>(
    `select r.id, ${key === "name" ? "r.name" : "(select value from cork_tables.all_cells where row_id = r.id and column_id = $3 limit 1)"} as raw
     from cork_tables.rows r where r.table_id = $1 and r.account_id = $2 order by r.id limit 2000`,
    key === "name" ? [feed.table_id, feed.account_id] : [feed.table_id, feed.account_id, key]);
  const wanted = new Map<string, string[]>();
  for (const r of rows) {
    const k = r.raw ? s.key(r.raw, feed.config) : null;
    if (k) wanted.set(k, [...(wanted.get(k) ?? []), r.id]);
  }
  // ponytail: 100 distinct keys a run keeps within free rate limits; batch APIs if a table outgrows it.
  const keys = [...wanted.keys()].slice(0, 100);
  let failed = "";
  const values: { row_id: string; key: string; value: string }[] = [];
  const keep: { row_id: string; key: string }[] = [];
  for (let i = 0; i < keys.length; i += 4) {
    await Promise.all(keys.slice(i, i + 4).map(async (k) => {
      try {
        const value = (await s.column(k, ctx))[field] ?? "";
        for (const row_id of wanted.get(k)!) values.push({ row_id, key: k, value });
      } catch (err) {
        failed ||= `${k}: ${(err as Error).message}`;
        keep.push(...wanted.get(k)!.map((row_id) => ({ row_id, key: k }))); // the last good value for this key stays
      }
    }));
  }
  const db = await pool().connect();
  try {
    await db.query("begin");
    // The feed may have been removed while it was fetching.
    if ((await db.query("select 1 from cb_feeds where id = $1 for share", [feed.id])).rowCount) {
      await db.query(`delete from cb_feed_values v where v.column_id = $1 and not exists
        (select 1 from jsonb_to_recordset($2::jsonb) x(row_id uuid, key text) where x.row_id = v.row_id and x.key = v.key)`, [feed.column_id, JSON.stringify(keep)]);
      await db.query(`insert into cb_feed_values (row_id, column_id, key, value) select x.row_id, $1, x.key, x.value
        from jsonb_to_recordset($2::jsonb) x(row_id uuid, key text, value text)
        on conflict (row_id, column_id) do update set key = excluded.key, value = excluded.value`, [feed.column_id, JSON.stringify(values)]);
    }
    await db.query("commit");
  } catch (err) { await db.query("rollback"); throw err; }
  finally { db.release(); }
  return failed ? failed.slice(0, 200) : null;
}

/** GitHub to Tasks, one way. A task someone deleted stays deleted. */
async function syncIssues(feed: Feed, ctx: Ctx): Promise<null> {
  const account = feed.account_id, repo = feed.config.repo;
  const since = feed.synced_at ? new Date(feed.synced_at.getTime() - 60_000).toISOString() : null;
  const issues = await SOURCES.github.rows!(since, ctx);
  if (!issues.length) return null;
  const mapped = new Map((await pool().query<{ external_id: string; task_id: string }>(
    "select external_id, task_id from cb_feed_rows where account_id = $1 and repo = lower($2)", [account, repo])).rows.map((r) => [r.external_id, r.task_id]));
  const tracked = new Map<number, Task>();
  for (const t of await listTasks(account))
    if (t.github?.issue && t.github.repo.toLowerCase() === repo.toLowerCase()) tracked.set(t.github.issue, t);
  for (const it of issues) {
    const title = `#${it.n} ${it.title}`.slice(0, 500);
    const known = mapped.get(String(it.n));
    let task = known ? await getTask(account, known) : tracked.get(it.n);
    if (!known) {
      if (!task && it.closed) continue;
      // src "github-feed" keeps these out of Google Tasks.
      task ??= (await createTask(account, { title, src: "github-feed", github: { repo, issue: it.n, url: it.url } })) ?? undefined;
      if (!task) continue;
      await pool().query("insert into cb_feed_rows (account_id, repo, external_id, task_id) values ($1, lower($2), $3, $4) on conflict do nothing", [account, repo, String(it.n), task.id]);
    }
    if (!task) continue;
    const patch = followGithub(task, it.closed);
    const retitle = task.title !== title && task.title.startsWith(`#${it.n} `);
    if (!patch && !retitle) continue;
    const saved = await updateTask(account, task.id, { ...patch, ...(retitle ? { title } : {}) });
    if (saved) await afterTaskChange(account, saved, "updated");
  }
  return null;
}

/** Every feed every 10 minutes. Safe to call twice (dev HMR). */
export function startFeedSync(): void {
  const g = globalThis as { __cbFeedSync?: boolean };
  if (g.__cbFeedSync) return;
  g.__cbFeedSync = true;
  const tick = async () => {
    try {
      if (!tableDraftWritable() || !(await draftTablesReady())) return;
      await ensureFeedTables();
      for (const feed of (await pool().query<Feed>("select * from cb_feeds order by id")).rows) await runFeed(feed);
    } catch (err) {
      console.error("feed sync:", (err as Error).message);
    }
  };
  setTimeout(tick, 45_000).unref?.();
  setInterval(tick, 10 * 60_000).unref?.();
}
