-- Stops writing the table model. The app's tables were never behind, so
-- nothing needs replaying. New-model-only rows (table view additions, quick
-- notes) stay in cork_tables. Turn both CORKBOARD_TABLES_* flags off too.
begin;
set local lock_timeout='3s';
drop trigger cork_sync on public.cb_items;
drop trigger cork_sync on public.cb_tasks;
drop trigger cork_sync on public.cb_links;
drop trigger cork_sync on public.cb_files;
drop trigger cork_sync on public.cb_columns;
drop trigger cork_sync on public.cb_people_fields;
drop trigger cork_sync on public.cb_accounts;
drop trigger cork_sync on public.cb_board_members;
commit;
