-- One-way, idempotent import into a TEST database. Never rewrites source rows.
-- Run only through the disposable test until production backup/cutover is approved.
begin;
set transaction isolation level repeatable read;
create table if not exists cork_tables.legacy_rows (
  family text not null, scope text not null, source_id text not null, id uuid not null unique default gen_random_uuid(),
  payload jsonb not null, primary key(family,scope,source_id)
);
create table if not exists cork_tables.legacy_fields (
  family text not null, scope text not null, source_id text not null, payload jsonb not null,
  primary key(family,scope,source_id)
);

insert into cork_tables.legacy_rows(family,scope,source_id,payload)
select 'item',board_id,id,data from cb_items
union all select 'task',account_id,id,to_jsonb(t) from cb_tasks t
on conflict do nothing;
insert into cork_tables.legacy_fields(family,scope,source_id,payload)
select 'column', account_id,id,to_jsonb(c) from cb_columns c
union all select 'person_fields',account_id,person_key,fields from cb_people_fields
union all select 'string',board_id,id,to_jsonb(l) from cb_links l
on conflict do nothing;

insert into cork_tables.tables(account_id,label,slug)
select a.id,x.label,x.slug from cb_accounts a cross join (values ('People','people'),('Tasks','tasks'),('Items','items'),('Quick notes','quick_notes')) as x(label,slug)
on conflict do nothing;
insert into cork_tables.columns(table_id,label,slug,position)
select t.id, c.label,c.slug,c.position from cork_tables.tables t
join (values ('people','Email','email',1),('people','Company','company',2),('people','Phone','phone',3),('people','Role','role',4),('people','Website','website',5),('people','Notes','notes',6),
 ('items','Type','kind',1),('items','Original text','original_text',2),('items','File ID','file_id',3),('items','File name','file_name',4),
 ('tasks','Status','status',1),('tasks','Due','due',2),('tasks','Hard due','hard_due',3),('tasks','Notes','notes',4),('quick_notes','Note','note',1)) as c(table_slug,label,slug,position)
 on t.slug=c.table_slug on conflict do nothing;

create temporary table imported_rows on commit drop as
select m.id, t.id as table_id, t.account_id, m.family, m.scope, m.payload,
       coalesce(nullif(trim(left(i.data->>'text',500)),''), '(untitled)') as name,
       i.updated_at as created_at,i.updated_at
from cork_tables.legacy_rows m join cb_items i on m.family='item' and m.scope=i.board_id and m.source_id=i.id
join cb_board_members b on b.board_id=i.board_id and b.role='owner'
join cork_tables.tables t on t.account_id=b.account_id and t.slug=case when i.data->>'kind'='contact' then 'people' else 'items' end
union all
select m.id,t.id,t.account_id,m.family,m.scope,m.payload,coalesce(nullif(trim(left(task.title,500)),''),'(untitled)'),task.created_at,task.updated_at
from cork_tables.legacy_rows m join cb_tasks task on m.family='task' and task.account_id=m.scope and task.id=m.source_id
join cork_tables.tables t on t.account_id=task.account_id and t.slug='tasks';

-- An existing public-to-project record stays linked only when the owner of the
-- projected row is still a member. Review orphaned records before cutover.
do $$ begin
  if (select count(*) from imported_rows where family='item') <> (select count(*) from cb_items) then
    raise exception 'A board has no mapped owner; stopping before commit';
  end if;
end $$;
insert into cork_tables.rows(id,table_id,account_id,name,created_at,updated_at)
select id,table_id,account_id,name,created_at,updated_at from imported_rows on conflict do nothing;
insert into cork_tables.project_rows(project_id,row_id)
select m.scope,m.id from imported_rows m where m.family='item'
union all
select m.payload->>'board_id',m.id from imported_rows m join cb_board_members bm on bm.board_id=m.payload->>'board_id' and bm.account_id=m.account_id where m.family='task'
on conflict do nothing;

insert into cork_tables.cells(row_id,column_id,table_id,value)
select m.id,c.id,m.table_id,left(x.val,10000) from imported_rows m
join cork_tables.tables t on t.id=m.table_id
join cork_tables.columns c on c.table_id=m.table_id
cross join lateral (values
  ('people','email',m.payload#>>'{contact,email}'),('people','company',m.payload#>>'{contact,company}'),
  ('people','phone',m.payload#>>'{contact,phone}'),('people','role',m.payload#>>'{contact,role}'),
  ('people','website',m.payload#>>'{contact,website}'),('people','notes',m.payload#>>'{contact,description}'),
  ('items','kind',m.payload->>'kind'),('items','original_text',m.payload->>'text'),
  ('items','file_id',m.payload->>'fileId'),('items','file_name',m.payload->>'fileName'),
  ('tasks','status',m.payload->>'status'),('tasks','due',m.payload->>'due'),
  ('tasks','hard_due',m.payload->>'hard_due'),('tasks','notes',m.payload->>'notes')) as x(tbl,col,val)
where x.tbl=t.slug and x.col=c.slug and x.val is not null on conflict do nothing;

-- Board-wide custom fields already visible to board members. Keep separate
-- column IDs for same-name fields from different projects; never guess a merge.
create temporary table projected_columns on commit drop as
select distinct r.table_id, c.id as legacy_id, c.name, 'legacy_' || md5(c.id) as slug
from imported_rows r join cb_columns c on c.scope='board:' || r.scope
join cork_tables.tables t on t.id=r.table_id and t.account_id=c.account_id
where r.family='item' and coalesce(length(trim(c.name)),0)>0;
insert into cork_tables.columns(table_id,label,slug,position)
select table_id,left(name,80),slug,100 from projected_columns on conflict do nothing;
insert into cork_tables.cells(row_id,column_id,table_id,value)
select r.id, col.id,r.table_id,left(coalesce(r.payload->'f'->>c.legacy_id,''),10000)
from imported_rows r join projected_columns c on c.table_id=r.table_id
join cork_tables.columns col on col.table_id=c.table_id and col.slug=c.slug
where r.family='item' and r.payload->'f' ? c.legacy_id on conflict do nothing;

-- Original link identity/direction/color remains in legacy_fields, including
-- multiple legacy strings between the same pair. The grid shows one link per pair.
insert into cork_tables.links(from_row,to_row,color)
select distinct on (a.id,b.id) a.id,b.id,l.color from cb_links l
join cork_tables.legacy_rows a on a.family='item' and a.scope=l.board_id and a.source_id=l.from_id
join cork_tables.legacy_rows b on b.family='item' and b.scope=l.board_id and b.source_id=l.to_id
where a.id<>b.id order by a.id,b.id,l.id on conflict do nothing;
insert into cork_tables.links(from_row,to_row,color)
select t.id,i.id,null from imported_rows t join cork_tables.legacy_rows i on i.family='item' and i.scope=t.payload->>'board_id' and i.source_id=t.payload->>'item_id'
where t.family='task' on conflict do nothing;
commit;
