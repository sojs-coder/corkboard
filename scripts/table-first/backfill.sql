-- One-way, idempotent import into a TEST database. Never rewrites source rows.
-- Run only through the disposable test until production backup/cutover is approved.
begin;
set transaction isolation level repeatable read;
insert into cork_tables.legacy_rows(family,scope,source_id,payload,source_updated_at)
select 'item',board_id,id,data,updated_at from cb_items
union all select 'task',account_id,id,to_jsonb(t),updated_at from cb_tasks t
on conflict do nothing;
insert into cork_tables.legacy_fields(family,scope,source_id,payload)
select 'column', account_id,id,to_jsonb(c) from cb_columns c
union all select 'person_fields',account_id,person_key,fields from cb_people_fields
union all select 'string',board_id,id,to_jsonb(l) from cb_links l
on conflict do nothing;
insert into cork_tables.legacy_files(board_id,file_id,metadata,stored_in_db,db_bytes)
select board_id,id,jsonb_build_object('id',id,'board_id',board_id,'name',name,'mime',mime,'size',size,'created_at',created_at),
 data is not null,octet_length(data) from cb_files on conflict do nothing;

insert into cork_tables.tables(account_id,label,slug)
select a.id,x.label,x.slug from cb_accounts a cross join (values ('People','people'),('Tasks','tasks'),('Items','items'),('Quick notes','quick_notes')) as x(label,slug)
on conflict do nothing;
insert into cork_tables.columns(table_id,label,slug,position)
select t.id, c.label,c.slug,c.position from cork_tables.tables t
join (values ('people','Email','email',1),('people','Company','company',2),('people','Phone','phone',3),('people','Role','role',4),('people','Website','website',5),('people','Notes','notes',6),
 ('items','Type','kind',1),('items','Original text','original_text',2),('items','File ID','file_id',3),('items','File name','file_name',4),
 ('tasks','Status','status',1),('tasks','Due','due',2),('tasks','Hard due','hard_due',3),('tasks','Notes','notes',4),('tasks','People','people',5),('tasks','Source','source',6),('quick_notes','Note','note',1)) as c(table_slug,label,slug,position)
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

-- A missing item owner is an error, never a reason to skip a source row.
-- Shared visibility is still based on current membership, not the target owner.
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
select m.payload->>'board_id',m.id from imported_rows m join cb_boards b on b.id=m.payload->>'board_id' where m.family='task'
on conflict do nothing;

insert into cork_tables.cells(row_id,column_id,table_id,value)
select m.id,c.id,m.table_id,x.val from imported_rows m
join cork_tables.tables t on t.id=m.table_id
join cork_tables.columns c on c.table_id=m.table_id
cross join lateral (values
  ('people','email',m.payload#>>'{contact,email}'),('people','company',m.payload#>>'{contact,company}'),
  ('people','phone',m.payload#>>'{contact,phone}'),('people','role',m.payload#>>'{contact,role}'),
  ('people','website',m.payload#>>'{contact,website}'),('people','notes',m.payload#>>'{contact,description}'),
  ('items','kind',m.payload->>'kind'),('items','original_text',m.payload->>'text'),
  ('items','file_id',m.payload->>'fileId'),('items','file_name',m.payload->>'fileName'),
  ('tasks','status',m.payload->>'status'),('tasks','due',m.payload->>'due'),
  ('tasks','hard_due',m.payload->>'hard_due'),('tasks','notes',m.payload->>'notes'),
  ('tasks','people',m.payload->>'people'),('tasks','source',m.payload->>'src')) as x(tbl,col,val)
where x.tbl=t.slug and x.col=c.slug and x.val is not null on conflict do nothing;

-- Keep the exact JSON value in legacy_rows; strings are unquoted in the grid.
-- A board column's creator may be an editor. Its scope, not its creator,
-- decides where it goes. Account-defined task columns remain owner metadata.
create temporary table projected_columns on commit drop as
select distinct r.table_id,c.id as legacy_id,c.name,'legacy_' || md5(c.id) as slug,
 r.family='task' as owner_only
from imported_rows r join cb_columns c on (r.family='item' and c.scope='board:' || r.scope)
 or (r.family='task' and c.scope='tasks' and c.account_id=r.account_id)
where coalesce(length(trim(c.name)),0)>0;
insert into cork_tables.columns(table_id,label,slug,position,owner_only)
select table_id,left(name,80),slug,100,owner_only from projected_columns on conflict do nothing;
insert into cork_tables.cells(row_id,column_id,table_id,value)
select r.id,col.id,r.table_id, v.data->>c.legacy_id
from imported_rows r join projected_columns c on c.table_id=r.table_id
join cork_tables.columns col on col.table_id=c.table_id and col.slug=c.slug
cross join lateral (select case when r.family='item' then r.payload->'f' else r.payload->'fields' end as data) v
where v.data->>c.legacy_id is not null on conflict do nothing;

insert into cork_tables.links(from_row,to_row,color,source_kind,source_scope,source_id)
select a.id,b.id,l.color,'board',l.board_id,l.id from cb_links l
join cork_tables.legacy_rows a on a.family='item' and a.scope=l.board_id and a.source_id=l.from_id
join cork_tables.legacy_rows b on b.family='item' and b.scope=l.board_id and b.source_id=l.to_id
on conflict do nothing;
insert into cork_tables.links(from_row,to_row,color,source_kind,source_scope,source_id)
select t.id,i.id,null,'task',t.scope,t.source_id from cork_tables.legacy_rows t
join cork_tables.legacy_rows i on i.family='item' and i.scope=t.payload->>'board_id' and i.source_id=t.payload->>'item_id'
where t.family='task' on conflict do nothing;

insert into cork_tables.legacy_file_refs(row_id,field_path,board_id,file_id,label)
select r.id,array['fileId'],r.scope,r.payload->>'fileId',r.payload->>'fileName'
from imported_rows r where r.family='item' and nullif(r.payload->>'fileId','') is not null
union all
select r.id,array['attachments', (f.n-1)::text],f.value->>'boardId',f.value->>'fileId',f.value->>'name'
from imported_rows r cross join lateral jsonb_array_elements(case when jsonb_typeof(r.payload->'attachments')='array' then r.payload->'attachments' else '[]' end) with ordinality f(value,n)
where r.family='task' and nullif(f.value->>'fileId','') is not null and nullif(f.value->>'boardId','') is not null
union all
select r.id,array['fields',f.key],f.value->>'boardId',f.value->>'fileId',f.value->>'name'
from imported_rows r cross join lateral (select case when r.family='item' then r.payload->'f' else r.payload->'fields' end as v) j
cross join lateral jsonb_each(case when jsonb_typeof(j.v)='object' then j.v else '{}' end) f
where nullif(f.value->>'fileId','') is not null and nullif(f.value->>'boardId','') is not null
on conflict do nothing;
commit;
