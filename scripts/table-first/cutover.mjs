import { readFileSync } from 'node:fs';

// Prints the one-transaction cutover. Writes wait on the table locks while the
// copy, triggers and parity gate run; reads continue. Any failure commits nothing.
// --rehearse ends in rollback. No connection or environment changes here.
const read = name => readFileSync(new URL(name,import.meta.url),'utf8');
const wrapped=read('backfill.sql').match(/^(?:--[^\n]*\n)*begin;\nset transaction isolation level repeatable read;\n([\s\S]*)\ncommit;\s*$/);
if (!wrapped) throw Error('Backfill transaction shape changed; review before cutover');
const refresh = process.argv.includes('--resume');
const end = process.argv.includes('--rehearse') ? 'rollback' : 'commit';
process.stdout.write(`begin isolation level repeatable read;
set local lock_timeout='2s';
set local statement_timeout='30s';
set local idle_in_transaction_session_timeout='30s';
set local search_path=pg_catalog,public;
lock table public.cb_accounts,public.cb_boards,public.cb_board_members,public.cb_items,public.cb_tasks,
  public.cb_links,public.cb_files,public.cb_columns,public.cb_people_fields in exclusive mode;
do $$ begin
  if pg_is_in_recovery() then raise exception 'Unexpected read-only target'; end if;
  -- The triggers run as whoever writes, so the app's own role must install them.
  if (select tableowner from pg_tables where schemaname='public' and tablename='cb_items') <> current_user
  then raise exception 'Run the cutover as the app database role'; end if;
end $$;
${refresh ? `do $$ begin
  if not exists (select 1 from cork_tables.release_state where singleton and mode='disabled' for update)
    then raise exception 'Reactivation requires a disabled table model'; end if;
end $$;
-- Run reconciliation as one transaction, then check only imported projections.
set local corkboard.parity_scope='live';
${read('refresh.sql')}` : `do $$ begin
  if to_regnamespace('cork_tables') is not null or to_regnamespace('cork_read') is not null
    then raise exception 'Unexpected existing table schema'; end if;
end $$;
${read('schema.sql')}
${wrapped[1]}
${read('live-sync.sql')}`}
${read('parity.sql')}
update cork_tables.release_state set mode='live' where singleton;
${end};
`);
