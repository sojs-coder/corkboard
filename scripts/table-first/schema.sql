-- Draft schema, deliberately not loaded at app startup. Use a disposable database.
create schema cork_tables;
revoke all on schema cork_tables from public;

create table cork_tables.tables (
  id uuid primary key default gen_random_uuid(),
  account_id text not null,
  label text not null check (char_length(trim(label)) between 1 and 80),
  slug text not null check (slug ~ '^[a-z][a-z0-9_]{0,47}$'),
  unique (account_id, slug), unique (id, account_id)
);
create table cork_tables.columns (
  id uuid primary key default gen_random_uuid(),
  table_id uuid not null references cork_tables.tables on delete cascade,
  label text not null check (char_length(trim(label)) between 1 and 80),
  slug text not null check (slug ~ '^[a-z][a-z0-9_]{0,47}$'),
  position integer not null default 0,
  unique (table_id, slug), unique (id, table_id)
);
create table cork_tables.rows (
  id uuid primary key default gen_random_uuid(),
  table_id uuid not null,
  account_id text not null,
  name text not null check (char_length(trim(name)) between 1 and 500),
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  foreign key (table_id, account_id) references cork_tables.tables(id, account_id) on delete cascade,
  unique (id, table_id)
);
create table cork_tables.cells (
  row_id uuid not null, column_id uuid not null, table_id uuid not null,
  value text not null check (char_length(value) <= 10000),
  foreign key (row_id, table_id) references cork_tables.rows(id, table_id) on delete cascade,
  foreign key (column_id, table_id) references cork_tables.columns(id, table_id) on delete cascade,
  primary key (row_id, column_id)
);
-- Existing board membership is the source of truth for project access.
create view cork_tables.projects as select id,name from public.cb_boards;
create view cork_tables.project_members as select board_id as project_id, account_id from public.cb_board_members;
create table cork_tables.project_rows (
  project_id text not null references public.cb_boards on delete cascade,
  row_id uuid not null references cork_tables.rows on delete cascade,
  primary key (project_id, row_id)
);
create table cork_tables.links (
  from_row uuid not null references cork_tables.rows on delete cascade,
  to_row uuid not null references cork_tables.rows on delete cascade,
  color text, primary key (from_row, to_row), check (from_row <> to_row)
);

-- Only the trusted app/provisioner writes here. Use independently authenticated
-- database roles, never an app-pool SET ROLE session. No runtime endpoint yet.
create table cork_tables.readers (
  role_name name primary key, account_id text not null unique
);
create schema cork_read;
revoke all on schema cork_read from public;
create view cork_read.rows with (security_barrier = true) as
  select r.id, r.table_id, t.label as table_name, r.name, r.created_at, r.updated_at
  from cork_tables.rows r join cork_tables.tables t on t.id = r.table_id
  join cork_tables.readers reader on reader.role_name = session_user
  where r.account_id = reader.account_id or exists (
    select 1 from cork_tables.project_rows pr join cork_tables.project_members pm using (project_id)
    where pr.row_id = r.id and pm.account_id = reader.account_id
  );
create view cork_read.cells with (security_barrier = true) as
  select c.row_id, c.column_id, col.label, col.slug, c.value
    from cork_tables.cells c join cork_read.rows r on r.id = c.row_id
    join cork_tables.columns col on col.id = c.column_id;
create view cork_read.projects with (security_barrier = true) as
  select p.id, p.name from cork_tables.projects p
    join cork_tables.project_members pm on pm.project_id = p.id
    join cork_tables.readers reader on reader.role_name = session_user and reader.account_id = pm.account_id;
create view cork_read.project_rows with (security_barrier = true) as
  select pr.project_id, pr.row_id from cork_tables.project_rows pr
    join cork_read.projects p on p.id = pr.project_id join cork_read.rows r on r.id = pr.row_id;
create view cork_read.links with (security_barrier = true) as
  select l.from_row, l.to_row, l.color from cork_tables.links l
    join cork_read.rows source on source.id = l.from_row join cork_read.rows target on target.id = l.to_row;
