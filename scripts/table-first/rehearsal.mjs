import { readFileSync } from 'node:fs';

// Emits rollback-only SQL; no connection, deployment or environment changes.
const read = name => readFileSync(new URL(name,import.meta.url),'utf8');
const schema=read('schema.sql'), parity=read('parity.sql');
const wrapped=read('backfill.sql').match(/^(?:--[^\n]*\n)*begin;\nset transaction isolation level repeatable read;\n([\s\S]*)\ncommit;\s*$/);
if (!wrapped) throw Error('Backfill transaction shape changed; review before rehearsal');
for (const sql of [schema,wrapped[1],parity]) {
  if (/^\s*(?:commit\b|rollback\b|begin\s*;|end\s*;\s*$|start transaction\b|\\)/im.test(sql)) {
    throw Error('Unexpected transaction or psql control in input');
  }
}
process.stdout.write(`begin isolation level repeatable read;
set local statement_timeout='6s';
set local lock_timeout='500ms';
set local idle_in_transaction_session_timeout='6s';
set local search_path=pg_catalog,public;
do $$ begin
  if pg_is_in_recovery() or to_regnamespace('cork_tables') is not null or to_regnamespace('cork_read') is not null
  then raise exception 'Unexpected rehearsal target'; end if;
end $$;
${schema}
${wrapped[1]}
${parity}
rollback;
select 'CLEAN' as result,to_regnamespace('cork_tables') is null as tables_absent,to_regnamespace('cork_read') is null as read_absent;
`);
