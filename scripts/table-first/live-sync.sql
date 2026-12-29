-- Every write to the app's source tables also writes the table model, in the
-- same transaction. Installed at cutover and disabled by rollback.sql. The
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

create function cork_tables.has_native_dependencies(rid uuid) returns boolean language sql stable as $f$
  select exists (select 1 from cork_tables.cells v join cork_tables.columns c on c.id=v.column_id where v.row_id=rid and c.position=0)
    or exists (select 1 from cork_tables.links l where l.source_kind='native' and rid in (l.from_row,l.to_row));
$f$;

create function cork_tables.sync_record(fam text, scp text, sid text) returns void language plpgsql as $f$
declare
  data jsonb; custom jsonb; owner text; title text; board text; tslug text;
  made timestamptz; changed timestamptz; rid uuid; tid uuid; old_tid uuid;
begin
  if fam='item' then
    select i.data,i.updated_at,i.updated_at,i.board_id,i.data->>'text' into data,made,changed,board,title
      from public.cb_items i where i.board_id=scp and i.id=sid;
  else
    select to_jsonb(t),t.created_at,t.updated_at,t.board_id,t.title into data,made,changed,board,title
      from public.cb_tasks t where t.account_id=scp and t.id=sid;
  end if;
  if not found then
    -- Wait for any native FK writer before checking. A writer starting after
    -- this lock cannot attach a new dependency to a disappearing row.
    select r.id into rid from cork_tables.rows r join cork_tables.legacy_rows a on a.id=r.id
      where a.family=fam and a.scope=scp and a.source_id=sid for update of r;
    if cork_tables.has_native_dependencies(rid) then
      raise exception using errcode='CB001',message='Cannot delete a record with table-only cells or links';
    end if;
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
  if owner is null then raise exception 'Project must have an owner before adding rows'; end if;
  title := coalesce(nullif(trim(left(title,500)),''),'(untitled)');
  perform cork_tables.ensure_account(owner);
  select id into tid from cork_tables.tables where account_id=owner and slug=tslug;
  insert into cork_tables.legacy_rows(family,scope,source_id,payload,source_updated_at) values(fam,scp,sid,data,changed)
    on conflict(family,scope,source_id) do update set payload=excluded.payload,source_updated_at=excluded.source_updated_at
    returning id into rid;
  select table_id into old_tid from cork_tables.rows where id=rid;
  if old_tid is not null and old_tid<>tid then
    if exists (select 1 from cork_tables.cells v join cork_tables.columns c on c.id=v.column_id
      where v.row_id=rid and c.position=0) then
      raise exception 'Record has table-only cells; review before changing its owner or type';
    end if;
    delete from cork_tables.cells where row_id=rid;
    update cork_tables.rows set table_id=tid,account_id=owner where id=rid;
  end if;
  insert into cork_tables.rows(id,table_id,account_id,name,created_at,updated_at) values(rid,tid,owner,title,made,changed)
    on conflict(id) do update set account_id=excluded.account_id,table_id=excluded.table_id,name=excluded.name,updated_at=excluded.updated_at;

  delete from cork_tables.project_rows where row_id=rid and project_id is distinct from board;
  if board is not null then
    insert into cork_tables.project_rows(project_id,row_id) select b.id,rid from public.cb_boards b where b.id=board on conflict do nothing;
  end if;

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
    where x.tbl=tslug and x.val is not null;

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

end $f$;

create function cork_tables.on_item() returns trigger language plpgsql as $f$
begin
  if not exists (select 1 from cork_tables.release_state where singleton and mode='live') then return null; end if;
  if tg_op<>'INSERT' then
    if tg_op='DELETE' or (old.board_id,old.id) is distinct from (new.board_id,new.id) then
      perform cork_tables.sync_record('item',old.board_id,old.id);
    end if;
  end if;
  if tg_op<>'DELETE' then
    perform cork_tables.sync_record('item',new.board_id,new.id);
  end if;
  return null;
end $f$;

create function cork_tables.on_task() returns trigger language plpgsql as $f$
begin
  if not exists (select 1 from cork_tables.release_state where singleton and mode='live') then return null; end if;
  if tg_op<>'INSERT' then
    if tg_op='DELETE' or (old.account_id,old.id) is distinct from (new.account_id,new.id) then
      perform cork_tables.sync_record('task',old.account_id,old.id);
    end if;
  end if;
  if tg_op<>'DELETE' then perform cork_tables.sync_record('task',new.account_id,new.id); end if;
  return null;
end $f$;

create function cork_tables.on_link() returns trigger language plpgsql as $f$
begin
  if not exists (select 1 from cork_tables.release_state where singleton and mode='live') then return null; end if;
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
  if not exists (select 1 from cork_tables.release_state where singleton and mode='live') then return null; end if;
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
  if not exists (select 1 from cork_tables.release_state where singleton and mode='live') then return null; end if;
  if tg_op<>'INSERT' then delete from cork_tables.legacy_fields where family='column' and scope=old.account_id and source_id=old.id; end if;
  if tg_op<>'DELETE' then
    c := new;
    insert into cork_tables.legacy_fields values('column',c.account_id,c.id,to_jsonb(c));
  end if;
  return null;
end $f$;

create function cork_tables.on_person_fields() returns trigger language plpgsql as $f$
begin
  if not exists (select 1 from cork_tables.release_state where singleton and mode='live') then return null; end if;
  if tg_op<>'INSERT' then delete from cork_tables.legacy_fields where family='person_fields' and scope=old.account_id and source_id=old.person_key; end if;
  if tg_op<>'DELETE' then insert into cork_tables.legacy_fields values('person_fields',new.account_id,new.person_key,new.fields); end if;
  return null;
end $f$;

create function cork_tables.on_account() returns trigger language plpgsql as $f$
begin
  if not exists (select 1 from cork_tables.release_state where singleton and mode='live') then return null; end if;
  if tg_op='DELETE' then delete from cork_tables.tables where account_id=old.id;
  else perform cork_tables.ensure_account(new.id); end if;
  return null;
end $f$;

create function cork_tables.on_owner() returns trigger language plpgsql as $f$
begin
  if not exists (select 1 from cork_tables.release_state where singleton and mode='live') then return null; end if;
  -- The app creates the owner before any cards and has no owner-transfer
  -- action. Refuse an out-of-band transfer of existing projected rows.
  if new.role='owner' and exists (select 1 from cork_tables.rows r
    join cork_tables.legacy_rows a on a.id=r.id where a.family='item'
    and a.scope=new.board_id and r.account_id<>new.account_id) then
    raise exception 'Owner transfer requires a separate migration';
  end if;
  return null;
end $f$;

-- Board FKs cascade project shares even while disabled. Refuse a board
-- deletion with a native share rather than silently removing that share.
create function cork_tables.guard_board_delete() returns trigger language plpgsql as $f$
begin
  if exists (select 1 from cork_tables.project_rows p where p.project_id=old.id
    and not exists (select 1 from cork_tables.legacy_rows a where a.id=p.row_id)) then
    raise exception using errcode='CB001',message='Cannot delete a project with native table shares';
  end if;
  return old;
end $f$;

-- Native edits take a key-share lock on the account before writing. An account
-- deletion holds the conflicting lock before this row trigger runs.
create function cork_tables.guard_account_delete() returns trigger language plpgsql as $f$
begin
  if exists (select 1 from cork_tables.rows r where r.account_id=old.id
    and (not exists (select 1 from cork_tables.legacy_rows a where a.id=r.id) or cork_tables.has_native_dependencies(r.id)))
  or exists (select 1 from cork_tables.tables t where t.account_id=old.id and
    (t.slug not in ('people','tasks','items','quick_notes') or exists (select 1 from cork_tables.columns c where c.table_id=t.id and c.position=0))) then
    raise exception using errcode='CB001',message='Cannot delete an account with native table data';
  end if;
  return old;
end $f$;

create trigger cork_guard_deletion before delete on public.cb_boards for each row execute function cork_tables.guard_board_delete();
create trigger cork_guard_deletion before delete on public.cb_accounts for each row execute function cork_tables.guard_account_delete();
create trigger cork_sync after insert or update or delete on public.cb_items for each row execute function cork_tables.on_item();
create trigger cork_sync after insert or update or delete on public.cb_tasks for each row execute function cork_tables.on_task();
create trigger cork_sync after insert or update or delete on public.cb_links for each row execute function cork_tables.on_link();
create trigger cork_sync after insert or update or delete on public.cb_files for each row execute function cork_tables.on_file();
create trigger cork_sync after insert or update or delete on public.cb_columns for each row execute function cork_tables.on_column();
create trigger cork_sync after insert or update or delete on public.cb_people_fields for each row execute function cork_tables.on_person_fields();
create trigger cork_sync after insert or delete on public.cb_accounts for each row execute function cork_tables.on_account();
create trigger cork_sync after insert or update on public.cb_board_members for each row execute function cork_tables.on_owner();
