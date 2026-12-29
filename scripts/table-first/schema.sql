-- Draft schema, deliberately not loaded at app startup. Use a disposable database.
create schema cork_tables;
revoke all on schema cork_tables from public;

-- Preview exists only for disposable fixtures. Production cutover sets live
-- before commit. Emergency rollback sets disabled without rewriting any data.
create table cork_tables.release_state (
  singleton boolean primary key default true check (singleton),
  mode text not null check (mode in ('preview','live','disabled'))
);
insert into cork_tables.release_state(mode) values ('preview');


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
  owner_only boolean not null default false,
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
  value text not null,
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
-- Imported board strings keep their own identity. New links are one per pair;
-- older duplicate pairs or self-strings remain distinguishable and recoverable.
create table cork_tables.links (
  id uuid primary key default gen_random_uuid(),
  from_row uuid not null references cork_tables.rows on delete cascade,
  to_row uuid not null references cork_tables.rows on delete cascade,
  color text, source_kind text not null default 'native' check (source_kind in ('native','board')),
  source_scope text, source_id text,
  check ((source_kind='native' and source_scope is null and source_id is null and from_row<>to_row)
    or (source_kind='board' and source_scope is not null and source_id is not null)),
  unique (source_kind,source_scope,source_id)
);
create unique index table_native_link_pair on cork_tables.links(from_row,to_row) where source_kind='native';
create index table_links_from on cork_tables.links(from_row);

-- Originals retain type, nulls, nested values, and source identity. They aren't
-- generic shared columns; the app checks the original audience before reading.
create table cork_tables.legacy_rows (
  family text not null check (family in ('item','task')), scope text not null, source_id text not null,
  id uuid not null unique default gen_random_uuid(), payload jsonb not null, source_updated_at timestamptz not null,
  primary key(family,scope,source_id)
);
create table cork_tables.legacy_fields (
  family text not null check (family in ('column','person_fields','string')),
  scope text not null, source_id text not null, payload jsonb not null,
  primary key(family,scope,source_id)
);
-- No object copies or new download ACL: the same board/file IDs reach the same
-- private object or Postgres bytes through the existing board-file route.
create table cork_tables.legacy_files (
  board_id text not null, file_id text not null, metadata jsonb not null,
  stored_in_db boolean not null, db_bytes bigint, primary key(board_id,file_id)
);
create table cork_tables.legacy_file_refs (
  row_id uuid not null references cork_tables.rows on delete cascade, field_path text[] not null,
  board_id text not null, file_id text not null, label text,
  primary key(row_id,field_path)
);
-- Legacy board rows remain member-visible; loose tasks remain visible only to
-- their owner. If a source changes boards or goes away, fail closed until reconciliation.
create view cork_tables.legacy_access as
  select a.id as row_id,m.account_id,m.board_id as project_id
  from cork_tables.legacy_rows a join public.cb_items i on a.family='item' and (i.board_id,i.id)=(a.scope,a.source_id)
  join public.cb_board_members m on m.board_id=i.board_id
  union all
  select a.id,m.account_id,m.board_id from cork_tables.legacy_rows a
  join public.cb_tasks t on a.family='task' and (t.account_id,t.id)=(a.scope,a.source_id)
  join public.cb_board_members m on m.board_id=t.board_id
  where t.board_id=a.payload->>'board_id'
  union all
  select a.id,t.account_id,null from cork_tables.legacy_rows a
  join public.cb_tasks t on a.family='task' and (t.account_id,t.id)=(a.scope,a.source_id)
  where t.board_id is null and a.payload->>'board_id' is null;

-- Definitions and values have separate writers. Read projected legacy
-- columns from the same snapshot rather than locking or refreshing every card.
create view cork_tables.all_columns as
  select c.*,null::text as source_id,null::text as source_scope,null::text as source_account
    from cork_tables.columns c
  union all
  select distinct (overlay(overlay(md5(r.table_id::text||':'||f.source_id) placing '5' from 13) placing '8' from 17))::uuid,
    r.table_id, left(trim(f.payload->>'name'),80), 'legacy_'||md5(f.source_id), 100, a.family='task',
    f.source_id,f.payload->>'scope',f.scope
  from cork_tables.legacy_rows a join cork_tables.rows r on r.id=a.id
  join cork_tables.legacy_fields f on f.family='column' and (
    (a.family='item' and f.payload->>'scope'='board:'||a.scope)
    or (a.family='task' and f.payload->>'scope'='tasks' and f.scope=r.account_id))
  where coalesce(length(trim(f.payload->>'name')),0)>0;
create view cork_tables.all_cells as
  select * from cork_tables.cells
  union all
  select a.id,c.id,r.table_id,v.value
  from cork_tables.legacy_rows a join cork_tables.rows r on r.id=a.id
  join cork_tables.all_columns c on c.table_id=r.table_id and c.source_id is not null and (
    (a.family='item' and c.source_scope='board:'||a.scope)
    or (a.family='task' and c.source_scope='tasks' and c.source_account=r.account_id))
  cross join lateral (select case when a.family='item' then a.payload->'f' else a.payload->'fields' end ->> c.source_id as value) v
  where v.value is not null;

-- Task/item relations span independent writers. Derive them from one MVCC
-- snapshot of their committed projections, rather than racing two triggers.
create view cork_tables.all_links as
  select id,from_row,to_row,color,source_kind,source_scope,source_id from cork_tables.links
  union all
  select t.id,t.id,i.id,null::text,'task'::text,t.scope,t.source_id
    from cork_tables.legacy_rows t join cork_tables.legacy_rows i
      on i.family='item' and i.scope=t.payload->>'board_id' and i.source_id=t.payload->>'item_id'
    join cork_tables.rows tr on tr.id=t.id join cork_tables.rows ir on ir.id=i.id
    where t.family='task';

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
  where exists (select 1 from cork_tables.release_state where singleton and mode<>'disabled')
    and (r.account_id = reader.account_id or exists (
    select 1 from cork_tables.project_rows pr join cork_tables.project_members pm using (project_id)
    where pr.row_id = r.id and pm.account_id = reader.account_id
  )) and (not exists (select 1 from cork_tables.legacy_rows a where a.id=r.id)
    or exists (select 1 from cork_tables.legacy_access g where g.row_id=r.id and g.account_id=reader.account_id));
create view cork_read.cells with (security_barrier = true) as
  select c.row_id, c.column_id, col.label, col.slug, c.value
    from cork_tables.all_cells c join cork_read.rows r on r.id = c.row_id
    join cork_tables.all_columns col on col.id = c.column_id
    join cork_tables.rows base on base.id=c.row_id
    where not col.owner_only or exists (select 1 from cork_tables.readers rr where rr.role_name=session_user and rr.account_id=base.account_id);
create view cork_read.projects with (security_barrier = true) as
  select p.id, p.name from cork_tables.projects p
    join cork_tables.project_members pm on pm.project_id = p.id
    join cork_tables.readers reader on reader.role_name = session_user and reader.account_id = pm.account_id
    where exists (select 1 from cork_tables.release_state where singleton and mode<>'disabled');
create view cork_read.project_rows with (security_barrier = true) as
  select pr.project_id, pr.row_id from cork_tables.project_rows pr
    join cork_read.projects p on p.id = pr.project_id join cork_read.rows r on r.id = pr.row_id;
create view cork_read.links with (security_barrier = true) as
  select l.from_row, l.to_row, l.color from cork_tables.all_links l
    join cork_read.rows source on source.id = l.from_row join cork_read.rows target on target.id = l.to_row;
