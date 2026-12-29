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
      row_id uuid not null, column_id uuid not null, value text not null, primary key (row_id, column_id));
    create table if not exists cb_feed_rows (
      feed_id uuid not null references cb_feeds on delete cascade, external_id text not null, task_id text not null,
      primary key (feed_id, external_id));
    create table if not exists cb_feed_secrets (
      account_id text not null references cb_accounts on delete cascade, source text not null, secret text not null,
      primary key (account_id, source));
  `).catch((err) => { ready = null; throw err; });
  return ready;
}
