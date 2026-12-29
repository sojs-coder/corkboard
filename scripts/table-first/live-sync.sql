-- Every write to the app's source tables also writes the table model, in the
-- same transaction. Installed by cutover.sql; removed by rollback.sql. The
-- source tables stay complete, so rolling back loses nothing.
-- A trigger error aborts the app write: run rollback.sql if that happens.

create function cork_tables.ensure_account(acct text) returns void language sql as $f$
  insert into cork_tables.tables(account_id,label,slug)
    select acct,x.label,x.slug from (values ('People','people'),('Tasks','tasks'),('Items','items'),('Quick notes','quick_notes')) x(label,slug)
    on conflict do nothing;
  insert into cork_tables.columns(table_id,label,slug,position)
    select t.id,c.label,c.slug,c.position from cork_tables.tables t join (values
     ('people','Email','email',1),('people','Company','company',2),('people','Phone','phone',3),('people','Role','role',4),('people','Website','website',5),('people','Notes','notes',6),
     ('items','Type','kind',1),('items','Original text','original_text',2),('items','File ID','file_id',3),('items','File name','file_name',4),
     ('tasks','Status','status',1),('tasks','Due','due',2),('tasks','Hard due','hard_due',3),('tasks','Notes','notes',4),('tasks','People','people',5),('tasks','Source','source',6),('quick_notes','Note','note',1)) c(table_slug,label,slug,position)
     on t.slug=c.table_slug where t.account_id=acct on conflict do nothing;
$f$;

create function cork_tables.sync_record(fam text, scp text, sid text) returns void language plpgsql as $f$
declare
  data jsonb; custom jsonb; owner text; title text; board text; tslug text;
  made timestamptz; changed timestamptz; rid uuid; tid uuid; old_tid uuid;
begin
  if fam='item' then
    select i.data,i.updated_at,i.updated_at,i.board_id,i.data->>'text' into data,made,changed,board,title
      from public.cb_items i where i.board_id=scp and i.id=sid for no key update;
  else
    select to_jsonb(t),t.created_at,t.updated_at,t.board_id,t.title into data,made,changed,board,title
      from public.cb_tasks t where t.account_id=scp and t.id=sid for no key update;
  end if;
  if not found then
    delete from cork_tables.rows r using cork_tables.legacy_rows a where r.id=a.id and a.family=fam and a.scope=scp and a.source_id=sid;
    delete from cork_tables.legacy_rows where family=fam and scope=scp and source_id=sid;
    return;
  end if;
  if fam='item' then
    select m.account_id into owner from public.cb_board_members m where m.board_id=scp and m.role='owner';
    tslug := case when data->>'kind'='contact' then 'people' else 'items' end;
    custom := data->'f';
  else
    owner := scp; tslug := 'tasks'; custom := data->'fields';
  end if;
  -- A board with no owner yet is picked up when the owner is added.
  if owner is null then return; end if;
  title := coalesce(nullif(trim(left(title,500)),''),'(untitled)');
  perform cork_tables.ensure_account(owner);
  select id into tid from cork_tables.tables where account_id=owner and slug=tslug;
  insert into cork_tables.legacy_rows(family,scope,source_id,payload,source_updated_at) values(fam,scp,sid,data,changed)
    on conflict(family,scope,source_id) do update set payload=excluded.payload,source_updated_at=excluded.source_updated_at
    returning id into rid;
  select table_id into old_tid from cork_tables.rows where id=rid;
  if old_tid is not null and old_tid<>tid then
    -- Keep columns the user added when a card changes between Items and People.
    insert into cork_tables.columns(table_id,label,slug,position,owner_only)
      select tid,c.label,c.slug,c.position,c.owner_only from cork_tables.cells v join cork_tables.columns c on c.id=v.column_id
      where v.row_id=rid and c.position=0 on conflict do nothing;
    create temporary table if not exists cork_moved(slug text,value text) on commit drop;
    delete from cork_moved;
    insert into cork_moved select c.slug,v.value from cork_tables.cells v join cork_tables.columns c on c.id=v.column_id where v.row_id=rid and c.position=0;
    delete from cork_tables.cells where row_id=rid;
    update cork_tables.rows set table_id=tid,account_id=owner where id=rid;
    insert into cork_tables.cells(row_id,column_id,table_id,value)
      select rid,c.id,tid,m.value from cork_moved m join cork_tables.columns c on c.table_id=tid and c.slug=m.slug;
  end if;
  insert into cork_tables.rows(id,table_id,account_id,name,created_at,updated_at) values(rid,tid,owner,title,made,changed)
    on conflict(id) do update set account_id=excluded.account_id,table_id=excluded.table_id,name=excluded.name,updated_at=excluded.updated_at;

  delete from cork_tables.project_rows where row_id=rid and project_id is distinct from board;
  if board is not null then
    insert into cork_tables.project_rows(project_id,row_id) select b.id,rid from public.cb_boards b where b.id=board on conflict do nothing;
  end if;

  insert into cork_tables.columns(table_id,label,slug,position,owner_only)
    select tid,coalesce(nullif(trim(left(trim(c.name),80)),''),'Field'),'legacy_'||md5(c.id),100,fam='task' from public.cb_columns c
    where ((fam='item' and c.scope='board:'||scp) or (fam='task' and c.scope='tasks' and c.account_id=owner)) and coalesce(length(trim(c.name)),0)>0
    on conflict do nothing;
  delete from cork_tables.cells v using cork_tables.columns c where v.column_id=c.id and v.row_id=rid and (c.position<>0 or c.slug like 'legacy\_%');
  insert into cork_tables.cells(row_id,column_id,table_id,value)
    select rid,col.id,tid,x.val from (values
      ('people','email',data#>>'{contact,email}'),('people','company',data#>>'{contact,company}'),
      ('people','phone',data#>>'{contact,phone}'),('people','role',data#>>'{contact,role}'),
      ('people','website',data#>>'{contact,website}'),('people','notes',data#>>'{contact,description}'),
      ('items','kind',data->>'kind'),('items','original_text',data->>'text'),
      ('items','file_id',data->>'fileId'),('items','file_name',data->>'fileName'),
      ('tasks','status',data->>'status'),('tasks','due',data->>'due'),('tasks','hard_due',data->>'hard_due'),
      ('tasks','notes',data->>'notes'),('tasks','people',data->>'people'),('tasks','source',data->>'src')) x(tbl,col,val)
    join cork_tables.columns col on col.table_id=tid and col.slug=x.col
    where x.tbl=tslug and x.val is not null
    union all
    select rid,col.id,tid,custom->>c.id from public.cb_columns c
    join cork_tables.columns col on col.table_id=tid and col.slug='legacy_'||md5(c.id)
    where ((fam='item' and c.scope='board:'||scp) or (fam='task' and c.scope='tasks' and c.account_id=owner))
      and coalesce(length(trim(c.name)),0)>0 and custom->>c.id is not null;

  delete from cork_tables.legacy_file_refs where row_id=rid;
  if fam='item' and nullif(data->>'fileId','') is not null then
    insert into cork_tables.legacy_file_refs values(rid,array['fileId'],scp,data->>'fileId',data->>'fileName');
  end if;
  if fam='task' then
    insert into cork_tables.legacy_file_refs
      select rid,array['attachments',(f.n-1)::text],f.value->>'boardId',f.value->>'fileId',f.value->>'name'
      from jsonb_array_elements(case when jsonb_typeof(data->'attachments')='array' then data->'attachments' else '[]' end) with ordinality f(value,n)
      where nullif(f.value->>'fileId','') is not null and nullif(f.value->>'boardId','') is not null;
  end if;
  insert into cork_tables.legacy_file_refs
    select rid,array['fields',f.key],f.value->>'boardId',f.value->>'fileId',f.value->>'name'
    from jsonb_each(case when jsonb_typeof(custom)='object' then custom else '{}' end) f
    where nullif(f.value->>'fileId','') is not null and nullif(f.value->>'boardId','') is not null
    on conflict do nothing;

  if fam='task' then
    delete from cork_tables.links where source_kind='task' and source_scope=scp and source_id=sid;
    insert into cork_tables.links(from_row,to_row,source_kind,source_scope,source_id)
      select rid,a.id,'task',scp,sid from cork_tables.legacy_rows a join cork_tables.rows r on r.id=a.id
      where a.family='item' and a.scope=board and a.source_id=data->>'item_id';
  end if;
end $f$;

create function cork_tables.on_item() returns trigger language plpgsql as $f$
begin
  if tg_op<>'INSERT' then
    if tg_op='DELETE' or (old.board_id,old.id) is distinct from (new.board_id,new.id) then
      perform cork_tables.sync_record('item',old.board_id,old.id);
    end if;
  end if;
  if tg_op<>'DELETE' then
    perform cork_tables.sync_record('item',new.board_id,new.id);
    if tg_op='INSERT' then
      perform cork_tables.sync_record('task',t.account_id,t.id) from public.cb_tasks t where t.board_id=new.board_id and t.item_id=new.id;
    end if;
  end if;
  return null;
end $f$;

create function cork_tables.on_task() returns trigger language plpgsql as $f$
begin
  if tg_op<>'INSERT' then
    if tg_op='DELETE' or (old.account_id,old.id) is distinct from (new.account_id,new.id) then
      perform cork_tables.sync_record('task',old.account_id,old.id);
      delete from cork_tables.links where source_kind='task' and source_scope=old.account_id and source_id=old.id;
    end if;
  end if;
  if tg_op<>'DELETE' then perform cork_tables.sync_record('task',new.account_id,new.id); end if;
  return null;
end $f$;

create function cork_tables.on_link() returns trigger language plpgsql as $f$
begin
  if tg_op<>'INSERT' then
    delete from cork_tables.links where source_kind='board' and source_scope=old.board_id and source_id=old.id;
    delete from cork_tables.legacy_fields where family='string' and scope=old.board_id and source_id=old.id;
  end if;
  if tg_op<>'DELETE' then
    insert into cork_tables.legacy_fields values('string',new.board_id,new.id,to_jsonb(new));
    insert into cork_tables.links(from_row,to_row,color,source_kind,source_scope,source_id)
      select a.id,b.id,new.color,'board',new.board_id,new.id from cork_tables.legacy_rows a, cork_tables.legacy_rows b
      where a.family='item' and a.scope=new.board_id and a.source_id=new.from_id
        and b.family='item' and b.scope=new.board_id and b.source_id=new.to_id;
  end if;
  return null;
end $f$;

create function cork_tables.on_file() returns trigger language plpgsql as $f$
begin
  if tg_op<>'INSERT' then delete from cork_tables.legacy_files where board_id=old.board_id and file_id=old.id; end if;
  if tg_op<>'DELETE' then
    insert into cork_tables.legacy_files values(new.board_id,new.id,
      jsonb_build_object('id',new.id,'board_id',new.board_id,'name',new.name,'mime',new.mime,'size',new.size,'created_at',new.created_at),
      new.data is not null,octet_length(new.data));
  end if;
  return null;
end $f$;

create function cork_tables.on_column() returns trigger language plpgsql as $f$
declare c public.cb_columns;
begin
  if tg_op<>'INSERT' then delete from cork_tables.legacy_fields where family='column' and scope=old.account_id and source_id=old.id; end if;
  if tg_op='DELETE' then
    delete from cork_tables.columns where slug='legacy_'||md5(old.id);
    return null;
  end if;
  c := new;
  insert into cork_tables.legacy_fields values('column',c.account_id,c.id,to_jsonb(c));
  if coalesce(length(trim(c.name)),0)=0 then
    delete from cork_tables.columns where slug='legacy_'||md5(c.id);
    return null;
  end if;
  update cork_tables.columns set label=coalesce(nullif(trim(left(trim(c.name),80)),''),'Field') where slug='legacy_'||md5(c.id);
  if c.scope like 'board:%' then
    perform cork_tables.sync_record('item',i.board_id,i.id) from public.cb_items i where 'board:'||i.board_id=c.scope and i.data->'f' ? c.id;
  elsif c.scope='tasks' then
    perform cork_tables.sync_record('task',t.account_id,t.id) from public.cb_tasks t where t.account_id=c.account_id and t.fields ? c.id;
  end if;
  return null;
end $f$;

create function cork_tables.on_person_fields() returns trigger language plpgsql as $f$
begin
  if tg_op<>'INSERT' then delete from cork_tables.legacy_fields where family='person_fields' and scope=old.account_id and source_id=old.person_key; end if;
  if tg_op<>'DELETE' then insert into cork_tables.legacy_fields values('person_fields',new.account_id,new.person_key,new.fields); end if;
  return null;
end $f$;

create function cork_tables.on_account() returns trigger language plpgsql as $f$
begin
  if tg_op='DELETE' then delete from cork_tables.tables where account_id=old.id;
  else perform cork_tables.ensure_account(new.id); end if;
  return null;
end $f$;

create function cork_tables.on_owner() returns trigger language plpgsql as $f$
begin
  if new.role='owner' then
    perform cork_tables.sync_record('item',i.board_id,i.id) from public.cb_items i where i.board_id=new.board_id;
  end if;
  return null;
end $f$;

create trigger cork_sync after insert or update or delete on public.cb_items for each row execute function cork_tables.on_item();
create trigger cork_sync after insert or update or delete on public.cb_tasks for each row execute function cork_tables.on_task();
create trigger cork_sync after insert or update or delete on public.cb_links for each row execute function cork_tables.on_link();
create trigger cork_sync after insert or update or delete on public.cb_files for each row execute function cork_tables.on_file();
create trigger cork_sync after insert or update or delete on public.cb_columns for each row execute function cork_tables.on_column();
create trigger cork_sync after insert or update or delete on public.cb_people_fields for each row execute function cork_tables.on_person_fields();
create trigger cork_sync after insert or delete on public.cb_accounts for each row execute function cork_tables.on_account();
create trigger cork_sync after insert or update on public.cb_board_members for each row execute function cork_tables.on_owner();
