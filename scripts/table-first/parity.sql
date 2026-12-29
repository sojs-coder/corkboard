-- Append inside the same repeatable-read transaction as the backfill, before
-- rollback or commit. Aggregate output only. All checks gate a future commit.
create temporary table table_parity_results (
  check_name text primary key, source_count bigint not null, target_count bigint not null,
  missing_or_changed bigint not null, extra_or_changed bigint not null
) on commit drop;

with expected as (
  select 'item' as family,i.board_id as scope,i.id as source_id,i.data as payload,i.updated_at as source_updated_at,
    b.account_id as owner,case when i.data->>'kind'='contact' then 'people' else 'items' end as slug
  from cb_items i left join cb_board_members b on b.board_id=i.board_id and b.role='owner'
  union all
  select 'task',t.account_id,t.id,to_jsonb(t),t.updated_at,t.account_id,'tasks' from cb_tasks t
), actual as (
  select a.family,a.scope,a.source_id,a.payload,a.source_updated_at,r.account_id as owner,t.slug
  from cork_tables.legacy_rows a left join cork_tables.rows r on r.id=a.id left join cork_tables.tables t on t.id=r.table_id
), missing as (select * from expected except all select * from actual), extra as (select * from actual except all select * from expected)
insert into table_parity_results
select f.family,(select count(*) from expected e where e.family=f.family),(select count(*) from actual a where a.family=f.family),
  (select count(*) from missing m where m.family=f.family),(select count(*) from extra x where x.family=f.family)
from (values ('item'),('task')) f(family);

with expected as (
  select 'column' family,c.account_id scope,c.id source_id,to_jsonb(c) payload from cb_columns c
  union all select 'person_fields',p.account_id,p.person_key,p.fields from cb_people_fields p
  union all select 'string',l.board_id,l.id,to_jsonb(l) from cb_links l
), actual as (select family,scope,source_id,payload from cork_tables.legacy_fields),
missing as (select * from expected except all select * from actual), extra as (select * from actual except all select * from expected)
insert into table_parity_results
select f.label,(select count(*) from expected e where e.family=f.family),(select count(*) from actual a where a.family=f.family),
  (select count(*) from missing m where m.family=f.family),(select count(*) from extra x where x.family=f.family)
from (values ('column','columns'),('person_fields','people_fields'),('string','string_originals')) f(family,label);

-- Compare the values users filter and sort on, not just their archived copies.
with source as (
  select a.id as row_id,r.table_id,i.board_id scope,r.account_id,'item' family,i.data payload,t.slug
  from cb_items i join cork_tables.legacy_rows a on (a.family,a.scope,a.source_id)=('item',i.board_id,i.id)
  join cork_tables.rows r on r.id=a.id join cork_tables.tables t on t.id=r.table_id
  union all select a.id,r.table_id,task.account_id,r.account_id,'task',to_jsonb(task),t.slug
  from cb_tasks task join cork_tables.legacy_rows a on (a.family,a.scope,a.source_id)=('task',task.account_id,task.id)
  join cork_tables.rows r on r.id=a.id join cork_tables.tables t on t.id=r.table_id
), candidates as (
  select q.row_id,q.table_id,c.slug,c.value,false owner_only from source q cross join lateral (values
    ('people','email',q.payload#>>'{contact,email}'),('people','company',q.payload#>>'{contact,company}'),
    ('people','phone',q.payload#>>'{contact,phone}'),('people','role',q.payload#>>'{contact,role}'),
    ('people','website',q.payload#>>'{contact,website}'),('people','notes',q.payload#>>'{contact,description}'),
    ('items','kind',q.payload->>'kind'),('items','original_text',q.payload->>'text'),
    ('items','file_id',q.payload->>'fileId'),('items','file_name',q.payload->>'fileName'),
    ('tasks','status',q.payload->>'status'),('tasks','due',q.payload->>'due'),('tasks','hard_due',q.payload->>'hard_due'),
    ('tasks','notes',q.payload->>'notes'),('tasks','people',q.payload->>'people'),('tasks','source',q.payload->>'src')) c(kind,slug,value)
   where c.kind=q.slug
  union all
  select q.row_id,q.table_id,'legacy_'||md5(d.id),case when q.family='item' then q.payload->'f'->>d.id else q.payload->'fields'->>d.id end,q.family='task'
  from source q join cb_columns d on (q.family='item' and d.scope='board:'||q.scope) or (q.family='task' and d.scope='tasks' and d.account_id=q.account_id)
  where coalesce(length(trim(d.name)),0)>0
), expected as (select * from candidates where value is not null), actual as (
  select x.row_id,x.table_id,c.slug,x.value,c.owner_only from cork_tables.all_cells x join cork_tables.all_columns c on c.id=x.column_id
  where coalesce(current_setting('corkboard.parity_scope',true),'') <> 'live'
    or (exists (select 1 from cork_tables.legacy_rows a where a.id=x.row_id) and (c.position<>0 or c.slug like 'legacy\_%'))
), missing as (select * from expected except all select * from actual), extra as (select * from actual except all select * from expected)
insert into table_parity_results
select 'grid_cells',(select count(*) from expected),(select count(*) from actual),(select count(*) from missing),(select count(*) from extra);

with expected as (
  select l.board_id as source_scope,l.id as source_id,f.id as from_row,t.id as to_row,l.color
  from cb_links l
  left join cork_tables.legacy_rows f on (f.family,f.scope,f.source_id)=('item',l.board_id,l.from_id)
  left join cork_tables.legacy_rows t on (t.family,t.scope,t.source_id)=('item',l.board_id,l.to_id)
), actual as (select source_scope,source_id,from_row,to_row,color from cork_tables.links where source_kind='board'),
missing as (select * from expected except all select * from actual), extra as (select * from actual except all select * from expected)
insert into table_parity_results
select 'board_links',(select count(*) from expected),(select count(*) from actual),(select count(*) from missing),(select count(*) from extra);

with expected as (
  select t.account_id as source_scope,t.id as source_id,f.id as from_row,d.id as to_row
  from cb_tasks t join cb_items item on (item.board_id,item.id)=(t.board_id,t.item_id)
  left join cork_tables.legacy_rows f on (f.family,f.scope,f.source_id)=('task',t.account_id,t.id)
  left join cork_tables.legacy_rows d on (d.family,d.scope,d.source_id)=('item',item.board_id,item.id)
), actual as (select source_scope,source_id,from_row,to_row from cork_tables.all_links where source_kind='task'),
missing as (select * from expected except all select * from actual), extra as (select * from actual except all select * from expected)
insert into table_parity_results
select 'task_item_links',(select count(*) from expected),(select count(*) from actual),(select count(*) from missing),(select count(*) from extra);

with expected as (
  select a.id as row_id,m.account_id,i.board_id as project_id
  from cb_items i join cb_board_members m on m.board_id=i.board_id
  join cork_tables.legacy_rows a on (a.family,a.scope,a.source_id)=('item',i.board_id,i.id)
  union all
  select a.id,coalesce(m.account_id,t.account_id),t.board_id from cb_tasks t
  left join cb_board_members m on m.board_id=t.board_id
  join cork_tables.legacy_rows a on (a.family,a.scope,a.source_id)=('task',t.account_id,t.id)
  where t.board_id is null or m.account_id is not null
), actual as (select * from cork_tables.legacy_access),
missing as (select * from expected except all select * from actual), extra as (select * from actual except all select * from expected)
insert into table_parity_results
select 'original_access',(select count(*) from expected),(select count(*) from actual),(select count(*) from missing),(select count(*) from extra);

with expected as (
  select a.id as row_id,i.board_id as project_id from cb_items i join cork_tables.legacy_rows a on (a.family,a.scope,a.source_id)=('item',i.board_id,i.id)
  union all select a.id,t.board_id from cb_tasks t join cork_tables.legacy_rows a on (a.family,a.scope,a.source_id)=('task',t.account_id,t.id) where t.board_id is not null
), actual as (select row_id,project_id from cork_tables.project_rows p
  where coalesce(current_setting('corkboard.parity_scope',true),'') <> 'live'
    or exists (select 1 from cork_tables.legacy_rows a where a.id=p.row_id)),
missing as (select * from expected except all select * from actual), extra as (select * from actual except all select * from expected)
insert into table_parity_results
select 'project_links',(select count(*) from expected),(select count(*) from actual),(select count(*) from missing),(select count(*) from extra);

with expected as (
  select board_id,id as file_id,jsonb_build_object('id',id,'board_id',board_id,'name',name,'mime',mime,'size',size,'created_at',created_at) metadata,
    data is not null as stored_in_db,octet_length(data)::bigint as db_bytes from cb_files
), actual as (select * from cork_tables.legacy_files),
missing as (select * from expected except all select * from actual), extra as (select * from actual except all select * from expected)
insert into table_parity_results
select 'files',(select count(*) from expected),(select count(*) from actual),(select count(*) from missing),(select count(*) from extra);

with wanted as (
  select a.id as row_id,array['fileId'] as field_path,i.board_id as board_id,i.data->>'fileId' as file_id,i.data->>'fileName' as label
  from cb_items i join cork_tables.legacy_rows a on (a.family,a.scope,a.source_id)=('item',i.board_id,i.id)
  where nullif(i.data->>'fileId','') is not null
  union all
  select a.id,array['attachments',(d.n-1)::text],d.val->>'boardId',d.val->>'fileId',d.val->>'name'
  from cb_tasks t join cork_tables.legacy_rows a on (a.family,a.scope,a.source_id)=('task',t.account_id,t.id)
  cross join lateral jsonb_array_elements(case when jsonb_typeof(t.attachments)='array' then t.attachments else '[]' end) with ordinality d(val,n)
  where nullif(d.val->>'fileId','') is not null and nullif(d.val->>'boardId','') is not null
  union all
  select a.id,array['fields',d.key],d.val->>'boardId',d.val->>'fileId',d.val->>'name'
  from (
    select 'item' family,board_id scope,id,data->'f' payload from cb_items
    union all select 'task',account_id,id,fields from cb_tasks
  ) f join cork_tables.legacy_rows a on (a.family,a.scope,a.source_id)=(f.family,f.scope,f.id)
  cross join lateral jsonb_each(case when jsonb_typeof(f.payload)='object' then f.payload else '{}' end) d(key,val)
  where nullif(d.val->>'fileId','') is not null and nullif(d.val->>'boardId','') is not null
), actual as (select * from cork_tables.legacy_file_refs),
missing as (select * from wanted except all select * from actual), extra as (select * from actual except all select * from wanted)
insert into table_parity_results
select 'file_references',(select count(*) from wanted),(select count(*) from actual),(select count(*) from missing),(select count(*) from extra);

-- An exact migration can faithfully retain a broken source reference. Keep it
-- visible in the source snapshot, but make it an explicit stop before rollout.
with refs as (
  select board_id,file_id from cork_tables.legacy_file_refs
  union all
  select d.val->>'boardId',d.val->>'fileId' from cb_people_fields p
  cross join lateral jsonb_each(case when jsonb_typeof(p.fields)='object' then p.fields else '{}' end) d(key,val)
  where nullif(d.val->>'fileId','') is not null and nullif(d.val->>'boardId','') is not null
), total as (
  select count(*) n,count(*) filter (where f.file_id is null or r.file_id !~ '^[A-Za-z0-9_-]{6,64}$' or r.board_id !~ '^[A-Za-z0-9_-]{6,64}$') broken
  from refs r left join cork_tables.legacy_files f using(board_id,file_id)
)
insert into table_parity_results select 'resolvable_files',n,n-broken,broken,0 from total;

with stats as (
  select count(*) n,count(*) filter(where stored_in_db and db_bytes is distinct from (metadata->>'size')::bigint) bad
  from cork_tables.legacy_files where stored_in_db
)
insert into table_parity_results select 'database_file_lengths',n,n-bad,bad,0 from stats;

select 'PARITY',check_name,source_count,target_count,missing_or_changed,extra_or_changed from table_parity_results order by check_name;
select 'STORAGE',count(*) filter (where stored_in_db),count(*) filter (where not stored_in_db) from cork_tables.legacy_files;
do $$ begin
  if exists (select 1 from table_parity_results where source_count<>target_count or missing_or_changed<>0 or extra_or_changed<>0) then
    raise exception 'Migration parity check failed';
  end if;
end $$;
