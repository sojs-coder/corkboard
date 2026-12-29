-- Example for a disposable database. Production provisioning and credentials
-- are intentionally outside this draft. Real connections must require auth.
create role cork_fixture_a login nosuperuser nocreatedb nocreaterole noinherit noreplication nobypassrls;
create role cork_fixture_b login nosuperuser nocreatedb nocreaterole noinherit noreplication nobypassrls;
revoke create on schema public from public;
insert into cork_tables.readers values ('cork_fixture_a','a'), ('cork_fixture_b','b');
grant usage on schema cork_read to cork_fixture_a, cork_fixture_b;
grant select on all tables in schema cork_read to cork_fixture_a, cork_fixture_b;
alter role cork_fixture_a set statement_timeout = '2s';
alter role cork_fixture_b set statement_timeout = '2s';
alter role cork_fixture_a set default_transaction_read_only = on;
alter role cork_fixture_b set default_transaction_read_only = on;
