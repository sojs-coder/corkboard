import { readFileSync } from 'node:fs';

// Prints the one-transaction cutover. Writes wait on the table locks while the
// copy, triggers and parity gate run; reads continue. Any failure commits nothing.
// --rehearse ends in rollback. No connection or environment changes here.
const read = name => readFileSync(new URL(name,import.meta.url),'utf8');
const wrapped=read('backfill.sql').match(/^(?:--[^\n]*\n)*begin;\nset transaction isolation level repeatable read;\n([\s\S]*)\ncommit;\s*$/);
if (!wrapped) throw Error('Backfill transaction shape changed; review before cutover');
const end = process.argv.includes('--rehearse') ? 'rollback' : 'commit';
process.stdout.write(`begin isolation level repeatable read;
set local lock_timeout='2s';
set local statement_timeout='30s';
set local idle_in_transaction_session_timeout='30s';
set local search_path=pg_catalog,public;
lock table public.cb_accounts,public.cb_boards,public.cb_board_members,public.cb_items,public.cb_tasks,
  public.cb_links,public.cb_files,public.cb_columns,public.cb_people_fields in exclusive mode;
do $$ begin
  if pg_is_in_recovery() or to_regnamespace('cork_tables') is not null or to_regnamespace('cork_read') is not null
  then raise exception 'Unexpected cutover target'; end if;
  -- The triggers run as whoever writes, so the app's own role must install them.
  if (select tableowner from pg_tables where schemaname='public' and tablename='cb_items') <> current_user
  then raise exception 'Run the cutover as the app database role'; end if;
end $$;
${read('schema.sql')}
${wrapped[1]}
${read('live-sync.sql')}
${read('parity.sql')}
${end};
`);
