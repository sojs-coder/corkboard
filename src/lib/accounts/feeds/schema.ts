import { pool } from "../db";

/**
 * Feed tables live beside the app tables and are made on first use. Feed values
 * are kept out of cork_tables.cells, so they never block deleting a source card
 * or person, and they never appear in shared project views.
 */
let ready: Promise<unknown> | null = null;
export function ensureFeedTables(): Promise<unknown> {
  ready ??= pool().query(`
    create table if not exists cb_feeds (
      id uuid primary key default gen_random_uuid(), account_id text not null references cb_accounts on delete cascade,
      kind text not null check (kind in ('column','rows')), source text not null, table_id uuid not null, column_id uuid,
      config jsonb not null, synced_at timestamptz, last_error text, created_at timestamptz not null default now());
    create table if not exists cb_feed_values (
      row_id uuid not null, column_id uuid not null, key text not null, value text not null, primary key (row_id, column_id));
    create unique index if not exists cb_feeds_one_per_repo on cb_feeds (account_id, lower(config->>'repo')) where kind = 'rows';
    -- Which task each issue became. Outlives the feed, so a deleted task stays deleted.
    create table if not exists cb_feed_rows (
      account_id text not null references cb_accounts on delete cascade, repo text not null, external_id text not null, task_id text not null,
      primary key (account_id, repo, external_id));
    -- A column's chosen type. Values stay text, so changing a type rewrites nothing.
    create table if not exists cb_column_types (column_id uuid primary key, type text not null, options jsonb not null default '[]');
    create table if not exists cb_feed_secrets (
      account_id text not null references cb_accounts on delete cascade, source text not null, secret text not null,
      primary key (account_id, source));
  `).catch((err) => { ready = null; throw err; });
  return ready;
}

const locks = new Map<string, Promise<unknown>>();
/** Feed sync and board sync take turns per account, so neither makes a task the other is making. */
export function withIssueLock<T>(account: string, run: () => Promise<T>): Promise<T> {
  const next = (locks.get(account) ?? Promise.resolve()).then(run, run);
  locks.set(account, next.catch(() => {}));
  return next;
}

/** "owner/repo#n" for every issue a feed has ever turned into a task, deleted or not. */
export async function fedIssues(account: string): Promise<Set<string>> {
  await ensureFeedTables();
  const r = await pool().query<{ repo: string; external_id: string }>("select repo, external_id from cb_feed_rows where account_id = $1", [account]);
  return new Set(r.rows.map((x) => `${x.repo}#${x.external_id}`));
}
