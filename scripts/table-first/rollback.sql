-- Fast emergency disable. No source-table DDL, no data restore. In-flight
-- table edits hold a share lock until commit; new edits and reads are refused.
-- Legacy writers keep working; retained table-only data remains hidden.
begin;
set local lock_timeout='3s';
update cork_tables.release_state set mode='disabled' where singleton;
commit;
