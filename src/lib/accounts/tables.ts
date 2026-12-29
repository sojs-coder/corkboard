import { pool } from './db';
import { z } from 'zod';
import { isId } from '../validate';
import { randomUUID } from 'node:crypto';
import { BoardDbStore } from '../store/account';
import { cleanTaskInput, createTask, updateTask } from './sheets';
import { afterTaskChange } from './taskHooks';

const label = z.string().trim().min(1).max(80);
const id = z.uuid();
export const filter = z.object({column: z.union([id, z.literal('name')]), op: z.enum(['contains','equals','blank']), value:z.string().max(400).default('')});
const offset = z.number().int().min(0).max(100_000).default(0);
export const queryGrid = z.object({table:id,offset, filters:z.array(filter).max(8).default([]), sortBy:z.union([id,z.literal('name')]).default('name'), descending:z.boolean().default(false)});
export const projectQuery = z.object({project:z.string().min(1).max(80),offset});
export const originalQuery = z.object({row:id});
export const originalsQuery = z.object({kind:z.enum(['column','person_fields']),offset});
export const linkSearch = z.object({row:id, term:z.string().trim().min(2).max(120)});
export const mutateGrid = z.discriminatedUnion('op', [
  z.object({op:z.literal('table'),label}),
  z.object({op:z.literal('column'),table:id,label}),
  z.object({op:z.literal('add'),table:id,name:z.string().trim().min(1).max(500)}),
  z.object({op:z.literal('rename'),row:id,name:z.string().trim().min(1).max(500)}),
  z.object({op:z.literal('cell'),row:id,column:id,value:z.string().max(10000)}),
  z.object({op:z.literal('link'),from:id,to:id}),
  z.object({op:z.literal('project'),row:id,project:z.string().min(1).max(80)}),
  z.object({op:z.literal('unshare'),row:id,project:z.string().min(1).max(80)}),
  z.object({op:z.literal('quick_note'),name:z.string().trim().min(1).max(500),note:z.string().trim().min(1).max(10000),project:z.string().min(1).max(80).optional()}),
]);
/** Never set this outside disposable review environments before cutover approval. */
export function tableDraftEnabled() { return process.env.CORKBOARD_TABLES_DRAFT === 'on'; }
export function tableDraftWritable() { return tableDraftEnabled() && process.env.CORKBOARD_TABLES_WRITE === 'on'; }

// r is a row alias; account is a bound parameter, never input text.
const rowVisible = (r: string, account: string) => `(not exists (select 1 from cork_tables.legacy_rows a where a.id=${r}.id)
  or exists (select 1 from cork_tables.legacy_access g where g.row_id=${r}.id and g.account_id=${account}))`;
export async function draftTablesReady() {
  if (!tableDraftEnabled()) return false;
  return Boolean((await pool().query("select to_regclass('cork_tables.legacy_access') as found")).rows[0]?.found);
}
const slug = (s: string) => (s.toLowerCase().replace(/[^a-z0-9]+/g,'_').replace(/^_+|_+$/g,'').replace(/^[^a-z]+/,'') || 'custom').slice(0,48);
export async function tableCatalog(account: string) {
  return (await pool().query<{id:string,label:string,slug:string}>(`select id,label,slug from cork_tables.tables where account_id=$1 order by label,id limit 100`,[account])).rows;
}
export async function gridProjects(account: string) {
  return (await pool().query<{id:string,name:string}>(`select b.id,b.name from cork_tables.projects b join cork_tables.project_members p on p.project_id=b.id where p.account_id=$1 order by b.name,b.id limit 200`,[account])).rows;
}
/** Membership is checked in the same statement that reads shared rows. */
export async function readProjectGrid(account: string, project: string, offset = 0) {
  const {rows} = await pool().query<{id:string;name:string;rows:{id:string;name:string;fields:{label:string;value:string}[]; imported:boolean; links:TableLink[]}[]}>(`
    select p.id,p.name,coalesce((select jsonb_agg(to_jsonb(item)) from (
      select r.id,r.name, (a.id is not null) as imported, coalesce((select jsonb_agg(
        jsonb_build_object('label',c.label,'value',v.value) order by c.position,c.id)
        from cork_tables.cells v join cork_tables.columns c on c.id=v.column_id where v.row_id=r.id and (not c.owner_only or r.account_id=$1)
      ),'[]'::jsonb) as fields,
      coalesce((select jsonb_agg(jsonb_build_object('id',l.id,'row',t.id,'name',t.name,'color',l.color) order by l.id)
        from cork_tables.links l join cork_tables.rows t on t.id=l.to_row
        join cork_tables.project_rows tr on tr.row_id=t.id and tr.project_id=p.id
        where l.from_row=r.id and l.source_kind in ('board','task')
          and (l.source_scope=p.id or (l.source_kind='task' and a.family='task'))
          and ${rowVisible('t','$1')}),'[]'::jsonb) as links
      from cork_tables.project_rows pr join cork_tables.rows r on r.id=pr.row_id
      left join cork_tables.legacy_rows a on a.id=r.id
      where pr.project_id=p.id and (a.id is null or exists (select 1 from cork_tables.legacy_access g
        where g.row_id=r.id and g.account_id=$1 and g.project_id=p.id))
      order by r.name,r.id limit 101 offset $3
    ) item),'[]'::jsonb) as rows
    from cork_tables.projects p join cork_tables.project_members m on m.project_id=p.id
    where p.id=$2 and m.account_id=$1`,[account,project,offset]);
  const result = rows[0];
  return result ? {...result, truncated:result.rows.length>100, rows:result.rows.slice(0,100)} : null;
}
export async function findLinkTargets(account: string, row: string, term: string) {
  const {rows} = await pool().query<{id:string;name:string;table:string}>(`
    select r.id,r.name,t.label as "table" from cork_tables.rows r join cork_tables.tables t on t.id=r.table_id
    where r.account_id=$1 and ${rowVisible('r','$1')} and r.id<>$2 and strpos(lower(r.name),lower($3))>0
      and exists(select 1 from cork_tables.rows origin where origin.id=$2 and origin.account_id=$1 and ${rowVisible('origin','$1')})
      and not exists(select 1 from cork_tables.links l where l.from_row=$2 and l.to_row=r.id)
    order by r.name,t.label,r.id limit 20`,[account,row,term]);
  return rows;
}
export async function readGrid(account: string, input: z.infer<typeof queryGrid>) {
  const db = pool();
  if (!(await db.query('select 1 from cork_tables.tables where id=$1 and account_id=$2',[input.table,account])).rowCount) return null;
  const {rows:columns} = await db.query<{id:string,label:string,slug:string}>(`select c.id,c.label,c.slug from cork_tables.columns c join cork_tables.tables t on t.id=c.table_id
    where c.table_id=$1 and t.account_id=$2 order by position,c.id limit 80`,[input.table,account]);
  const params: string[] = [input.table,account];
  const sql: string[] = [];
  for (const f of input.filters) {
    let expr = 'r.name';
    if (f.column !== 'name') {
      if (!columns.some(c=>c.id===f.column)) return null;
      params.push(f.column);
      expr = `(select value from cork_tables.cells where row_id=r.id and column_id=$${params.length})`;
    }
    if (f.op === 'blank') sql.push(`coalesce(${expr}, '') = ''`);
    else {
      params.push(f.value);
      const val = `$${params.length}`;
      sql.push(f.op === 'contains' ? `strpos(lower(${expr}),lower(${val})) > 0` : `${expr} = ${val}`);
    }
  }
  let sortExpr = 'r.name';
  if (input.sortBy !== 'name') {
    if (!columns.some(c=>c.id===input.sortBy)) return null;
    params.push(input.sortBy);
    sortExpr = `(select value from cork_tables.cells where row_id=r.id and column_id=$${params.length})`;
  }
  params.push(String(input.offset));
  const offsetParam = `$${params.length}::integer`;
  const client = await db.connect();
  try {
    await client.query('begin read only');
    await client.query("set local statement_timeout = '2s'");
    const {rows} = await client.query<{id:string,name:string,cells:Record<string,string>,projects:{id:string,name:string}[],links:TableLink[],imported:boolean}>(`select r.id,r.name,(a.id is not null) as imported,
      coalesce((select jsonb_object_agg(c.column_id,c.value) from cork_tables.cells c where c.row_id=r.id),'{}'::jsonb) as cells,
      coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name)) from cork_tables.project_rows pr join cork_tables.projects p on p.id=pr.project_id join cork_tables.project_members pm on pm.project_id=p.id and pm.account_id=$2 where pr.row_id=r.id),'[]'::jsonb) as projects,
      coalesce((select jsonb_agg(jsonb_build_object('id',l.id,'row',t.id,'name',t.name,'color',l.color) order by l.id) from cork_tables.links l join cork_tables.rows t on t.id=l.to_row where l.from_row=r.id and (t.account_id=$2 or l.source_kind='task') and ${rowVisible('t','$2')}),'[]'::jsonb) as links
      from cork_tables.rows r left join cork_tables.legacy_rows a on a.id=r.id
      where r.table_id=$1 and r.account_id=$2 and ${rowVisible('r','$2')} ${sql.length ? `and ${sql.join(' and ')}` : ''}
      order by ${sortExpr} ${input.descending ? 'desc' : 'asc'} nulls last, r.id limit 201 offset ${offsetParam}`,params);
    return {columns, rows:rows.slice(0,200), truncated:rows.length>200};
  } finally {
    try { await client.query('rollback'); client.release(); } catch { client.release(true); }
  }
}
type Source = {id:string;family:'item'|'task';scope:string;source_id:string;payload:any};
async function syncInstalled() {
  return Boolean((await pool().query("select 1 from pg_trigger where tgname='cork_sync' and tgrelid='public.cb_tasks'::regclass")).rowCount);
}
async function importedSource(account: string, row: string) {
  return (await pool().query<Source>(`select a.id,a.family,a.scope,a.source_id,a.payload from cork_tables.legacy_rows a
    join cork_tables.rows r on r.id=a.id where a.id=$1 and r.account_id=$2
    and exists (select 1 from cork_tables.legacy_access g where g.row_id=a.id and g.account_id=$2)`,[row,account])).rows[0];
}
const CONTACT_COLUMNS: Record<string,string> = {email:'email',company:'company',phone:'phone',role:'role',website:'website',notes:'description'};
const TASK_COLUMNS: Record<string,string> = {status:'status',due:'due',hard_due:'hardDue',notes:'notes'};
/** Without the triggers, an edit would not come back to this view, so refuse it. */
async function writeImported(account: string, source: Source, m: z.infer<typeof mutateGrid>) {
  if (!('row' in m) || !(await syncInstalled())) return;
  const db = pool();
  const done = {id:source.id};
  const task = async (patch: Record<string,unknown>) => {
    const input = cleanTaskInput(patch,false);
    const saved = input && await updateTask(account,source.source_id,input);
    if (!saved) return;
    await afterTaskChange(account,saved,'updated');
    return done;
  };
  const item = async (patch: Record<string,unknown>) =>
    (await new BoardDbStore(db,source.scope).patchItem(source.source_id,patch)) ? done : undefined;
  if (m.op==='rename') return source.family==='task' ? task({title:m.name}) : item({text:m.name});
  if (m.op!=='cell') return;
  const column = (await db.query<{slug:string;position:number}>(`select c.slug,c.position from cork_tables.columns c
    join cork_tables.rows r on r.table_id=c.table_id where c.id=$1 and r.id=$2`,[m.column,source.id])).rows[0];
  if (!column) return;
  if (column.slug.startsWith('legacy_')) {
    const custom = (await db.query<{id:string}>(`select id from public.cb_columns where 'legacy_'||md5(id)=$1 and type='text' and scope=$2`,
      [column.slug, source.family==='task' ? 'tasks' : `board:${source.scope}`])).rows[0];
    if (!custom) return;
    return source.family==='task' ? task({fields:{[custom.id]:m.value || null}}) : item({f:{[custom.id]:m.value || null}});
  }
  if (column.position===0) {
    // A column the user added in this view: it lives only in the table model.
    await db.query(`insert into cork_tables.cells(row_id,column_id,table_id,value) select r.id,$2,r.table_id,$3 from cork_tables.rows r where r.id=$1
      on conflict (row_id,column_id) do update set value=excluded.value`,[source.id,m.column,m.value]);
    return done;
  }
  if (source.family==='task') return Object.hasOwn(TASK_COLUMNS,column.slug) ? task({[TASK_COLUMNS[column.slug]]:m.value}) : undefined;
  if (column.slug==='original_text') return item({text:m.value});
  if (source.payload?.kind!=='contact' || !Object.hasOwn(CONTACT_COLUMNS,column.slug)) return;
  const current = (await db.query<{contact:Record<string,unknown>|null}>(`select data->'contact' as contact from public.cb_items where board_id=$1 and id=$2`,[source.scope,source.source_id])).rows[0];
  return current ? item({contact:{...current.contact,[CONTACT_COLUMNS[column.slug]]:m.value}}) : undefined;
}
export async function writeGrid(account: string, m: z.infer<typeof mutateGrid>) {
  if (!tableDraftWritable()) return;
  const db = pool();
  // Imported rows are edited through the app's own write paths, so both views
  // and the Google/GitHub sync hooks see one record.
  if ('row' in m) {
    const source = await importedSource(account,m.row);
    if (source) return writeImported(account,source,m);
  }
  if (m.op==='link') {
    const [from,to] = [await importedSource(account,m.from), await importedSource(account,m.to)];
    if (from && to && from.family==='item' && to.family==='item' && from.scope===to.scope && from.id!==to.id && await syncInstalled()) {
      const exists = await db.query('select 1 from public.cb_links where board_id=$1 and from_id=$2 and to_id=$3',[from.scope,from.source_id,to.source_id]);
      if (exists.rowCount) return;
      await new BoardDbStore(db,from.scope).putLink({id:randomUUID(),from:from.source_id,to:to.source_id,color:'red'});
      return {id:m.from};
    }
  }
  if (m.op==='add') {
    const tasks = await db.query("select 1 from cork_tables.tables where id=$1 and account_id=$2 and slug='tasks'",[m.table,account]);
    if (tasks.rowCount && await syncInstalled()) {
      const task = await createTask(account,{title:m.name,src:'you'});
      if (!task) return;
      await afterTaskChange(account,task,'created');
      return (await db.query("select id from cork_tables.legacy_rows where family='task' and scope=$1 and source_id=$2",[account,task.id])).rows[0];
    }
  }
  switch (m.op) {
    case 'table': return (await db.query(`insert into cork_tables.tables(account_id,label,slug) select $1::text,$2,$3 where (select count(*) from cork_tables.tables where account_id=$1)<100 on conflict do nothing returning id`,[account,m.label,slug(m.label)])).rows[0];
    case 'column': return (await db.query(`insert into cork_tables.columns(table_id,label,slug) select id,$3,$4 from cork_tables.tables where id=$1 and account_id=$2 and (select count(*) from cork_tables.columns where table_id=$1)<80 on conflict do nothing returning id`,[m.table,account,m.label,slug(m.label)])).rows[0];
    case 'add': return (await db.query(`insert into cork_tables.rows(table_id,account_id,name) select id,account_id,$3 from cork_tables.tables where id=$1 and account_id=$2 returning id`,[m.table,account,m.name])).rows[0];
    case 'rename': return (await db.query(`update cork_tables.rows set name=$3,updated_at=now() where id=$1 and account_id=$2 returning id`,[m.row,account,m.name])).rows[0];
    case 'cell': return (await db.query(`insert into cork_tables.cells(row_id,column_id,table_id,value) select r.id,c.id,r.table_id,$4 from cork_tables.rows r join cork_tables.columns c using(table_id)
      where r.id=$1 and c.id=$2 and r.account_id=$3 on conflict (row_id,column_id) do update set value=excluded.value returning row_id as id`,[m.row,m.column,account,m.value])).rows[0];
    case 'project': return (await db.query(`insert into cork_tables.project_rows(project_id,row_id) select p.project_id,r.id from cork_tables.rows r join cork_tables.project_members p on p.account_id=r.account_id
      where r.id=$1 and p.project_id=$2 and r.account_id=$3 on conflict do nothing returning row_id as id`,[m.row,m.project,account])).rows[0];
    case 'unshare': return (await db.query(`delete from cork_tables.project_rows p using cork_tables.rows r
      where r.id=p.row_id and p.row_id=$1 and p.project_id=$2 and r.account_id=$3 returning p.row_id as id`,[m.row,m.project,account])).rows[0];
    case 'quick_note': {
      const client = await db.connect();
      try {
        await client.query('begin');
        const table = (await client.query(`insert into cork_tables.tables(account_id,label,slug) values($1,'Quick notes','quick_notes') on conflict(account_id,slug) do nothing returning id`,[account])).rows[0] ??
          (await client.query(`select id from cork_tables.tables where slug='quick_notes' and account_id=$1`,[account])).rows[0];
        const col = (await client.query(`insert into cork_tables.columns(table_id,label,slug) values($1,'Note','note') on conflict(table_id,slug) do nothing returning id`,[table.id])).rows[0] ??
          (await client.query(`select id from cork_tables.columns where slug='note' and table_id=$1`,[table.id])).rows[0];
        const row = (await client.query(`insert into cork_tables.rows(table_id,account_id,name) values($1,$2,$3) returning id`,[table.id,account,m.name])).rows[0];
        await client.query(`insert into cork_tables.cells(row_id,column_id,table_id,value) values($1,$2,$3,$4)`,[row.id,col.id,table.id,m.note]);
        if (m.project) {
          const attached = await client.query(`insert into cork_tables.project_rows(project_id,row_id)
            select project_id,$1 from cork_tables.project_members where project_id=$2 and account_id=$3 returning row_id`,[row.id,m.project,account]);
          if (!attached.rowCount) { await client.query('rollback'); return; }
        }
        await client.query('commit'); return {...row, table:table.id};
      } catch (error) { await client.query('rollback'); throw error; }
      finally { client.release(); }
    }
    case 'link': return (await db.query(`insert into cork_tables.links(from_row,to_row) select a.id,b.id from cork_tables.rows a join cork_tables.rows b on a.account_id=b.account_id
      where a.id=$1 and b.id=$2 and a.account_id=$3 and a.id<>b.id on conflict do nothing returning from_row as id`,[m.from,m.to,account])).rows[0];
  }
}

export type TableLink = {id:string;row:string;name:string;color:string|null};
export type ImportedFile = {label:string;href:string};
type OriginalEntry = {scope:string;key:string;payload:unknown;files:ImportedFile[]};
const fileHref = (board:string, file:string) => `/api/v2/boards/${encodeURIComponent(board)}/files/${encodeURIComponent(file)}?download`;
export async function readOriginal(account:string,row:string) {
  const db=pool();
  const result=(await db.query<{family:'item'|'task';payload:unknown}>(`
    select a.family,a.payload from cork_tables.legacy_rows a
    where a.id=$1 and exists (select 1 from cork_tables.legacy_access g where g.row_id=a.id and g.account_id=$2)`,[row,account])).rows[0];
  if (!result) return null;
  const entries=(await db.query<{board_id:string;file_id:string;label:string}>(`
    select f.board_id,f.file_id,coalesce(nullif(f.label,''),stored.name) as label
    from cork_tables.legacy_file_refs f join public.cb_files stored on (stored.board_id,stored.id)=(f.board_id,f.file_id)
    join public.cb_board_members m on m.board_id=f.board_id and m.account_id=$2
    where f.row_id=$1 and exists (select 1 from cork_tables.legacy_access g where g.row_id=f.row_id and g.account_id=$2)
    order by f.field_path`,[row,account])).rows;
  const files=entries.flatMap(f=>isId(f.board_id) && isId(f.file_id) ? [{label:f.label,href:fileHref(f.board_id,f.file_id)}] : []);
  return {...result,files};
}
export async function listOriginals(account:string,input:z.infer<typeof originalsQuery>) {
  const db=pool();
  const entries=(await db.query<{scope:string;key:string;payload:unknown}>(`
    select a.scope,a.source_id as key,a.payload from cork_tables.legacy_fields a
    where a.family=$2 and (
      (a.family='person_fields' and a.scope=$1) or
      (a.family='column' and ((a.scope=$1 and a.payload->>'scope' in ('tasks','people')) or exists (
        select 1 from public.cb_board_members b where b.account_id=$1 and 'board:'||b.board_id=a.payload->>'scope'))))
    order by a.scope,a.source_id limit 51 offset $3`,[account,input.kind,input.offset])).rows;
  const visible=entries.slice(0,50);
  const refs=visible.flatMap((entry,i)=>{
    if (input.kind!=='person_fields' || !entry.payload || typeof entry.payload!=='object') return [];
    return Object.values(entry.payload).flatMap(ref=>ref && typeof ref==='object' && isId(ref.boardId) && isId(ref.fileId)
      ? [{i,board:ref.boardId,file:ref.fileId,label:typeof ref.name==='string' ? ref.name : ''}] : []);
  });
  const result:OriginalEntry[]=visible.map(entry=>({...entry,files:[]}));
  if (refs.length) {
    const matches=(await db.query<{i:number;board:string;file:string;label:string}>(`
      select x.i,x.board,x.file,coalesce(nullif(x.label,''),f.name) as label
      from jsonb_to_recordset($2::jsonb) x(i integer,board text,file text,label text)
      join public.cb_files f on (f.board_id,f.id)=(x.board,x.file)
      join public.cb_board_members m on m.board_id=f.board_id and m.account_id=$1`,[account,JSON.stringify(refs)])).rows;
    for (const m of matches) result[m.i]?.files.push({label:m.label,href:fileHref(m.board,m.file)});
  }
  return {entries:result,truncated:entries.length>50};
}
