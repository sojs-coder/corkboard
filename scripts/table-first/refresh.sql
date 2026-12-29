-- Rebuild from the current source while retaining IDs and native data. Source
-- locks and the disabled release-state lock are taken by cutover.mjs.
create temporary table stale_imports on commit drop as
select a.id from cork_tables.legacy_rows a where
  (a.family='item' and not exists (select 1 from public.cb_items i where (i.board_id,i.id)=(a.scope,a.source_id)))
  or (a.family='task' and not exists (select 1 from public.cb_tasks t where (t.account_id,t.id)=(a.scope,a.source_id)));

-- Never cascade away native data, transfer it to a different owner or merge
-- columns when the user's source record changed type while disabled. Stop and
-- review recovery of those exact dependencies before trying again.
do $$ begin
  if exists (select 1 from stale_imports s join cork_tables.cells c on c.row_id=s.id
    join cork_tables.columns d on d.id=c.column_id where d.position=0)
  or exists (select 1 from stale_imports s join cork_tables.links l
    on l.source_kind='native' and s.id in (l.from_row,l.to_row)) then
    raise exception 'A deleted imported record has native data; review before reactivation';
  end if;
  if exists (select 1 from cork_tables.legacy_rows a join cork_tables.rows r on r.id=a.id
    join cork_tables.tables g on g.id=r.table_id
    join public.cb_items i on a.family='item' and (a.scope,a.source_id)=(i.board_id,i.id)
    left join public.cb_board_members m on m.board_id=i.board_id and m.role='owner'
    where m.account_id is distinct from r.account_id
      or g.slug is distinct from case when i.data->>'kind'='contact' then 'people' else 'items' end)
  then raise exception 'An imported record changed owner or type; review before reactivation'; end if;
end $$;
delete from cork_tables.rows r using stale_imports s where r.id=s.id;
delete from cork_tables.legacy_rows r using stale_imports s where r.id=s.id;

do $$ declare r record; begin
  for r in select id from public.cb_accounts loop perform cork_tables.ensure_account(r.id); end loop;
  for r in select board_id,id from public.cb_items loop perform cork_tables.sync_record('item',r.board_id,r.id); end loop;
  for r in select account_id,id from public.cb_tasks loop perform cork_tables.sync_record('task',r.account_id,r.id); end loop;
end $$;

delete from cork_tables.legacy_fields;
insert into cork_tables.legacy_fields(family,scope,source_id,payload)
select 'column',c.account_id,c.id,to_jsonb(c) from public.cb_columns c
union all select 'person_fields',p.account_id,p.person_key,p.fields from public.cb_people_fields p
union all select 'string',l.board_id,l.id,to_jsonb(l) from public.cb_links l;

delete from cork_tables.legacy_files;
insert into cork_tables.legacy_files(board_id,file_id,metadata,stored_in_db,db_bytes)
select board_id,id,jsonb_build_object('id',id,'board_id',board_id,'name',name,'mime',mime,'size',size,'created_at',created_at),
 data is not null,octet_length(data) from public.cb_files;

delete from cork_tables.links l where l.source_kind='board' and not exists (
  select 1 from public.cb_links b where (b.board_id,b.id)=(l.source_scope,l.source_id));
insert into cork_tables.links(from_row,to_row,color,source_kind,source_scope,source_id)
select a.id,b.id,l.color,'board',l.board_id,l.id from public.cb_links l
join cork_tables.legacy_rows a on a.family='item' and a.scope=l.board_id and a.source_id=l.from_id
join cork_tables.legacy_rows b on b.family='item' and b.scope=l.board_id and b.source_id=l.to_id
on conflict(source_kind,source_scope,source_id) do update set from_row=excluded.from_row,to_row=excluded.to_row,color=excluded.color;
