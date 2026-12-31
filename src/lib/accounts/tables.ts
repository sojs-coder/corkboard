import { pool } from './db';
import { z } from 'zod';
import { cleanContact, cleanPatch, isId } from '../validate';
import type { Contact, Item } from '../types';
import type { TaskAttachment, TaskGithub } from '../sheets';
import { liftTodo } from './todos';
import { parseStructured, structuredItems, structuredText } from './cellText';
import { COLUMN_KINDS, KIND_IDS, parseItems, resolveType, type Kind } from '../columnTypes';
import { SOURCES } from './feeds/sources';
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { cleanTaskInput, createTask, deleteTask, getTask, updateTask } from './sheets';
import { deleteGoogleCopy } from '../google/tasks';
import { placeNew } from '../mcp/board';
import { BoardDbStore } from '../store/account';
import { cleanNewItem } from '../validate';
import { afterTaskChange } from './taskHooks';
import { ensureFeedTables } from './feeds/schema';

// Stored cells plus what data feeds fetched. A feed column only ever holds feed values.
const CELLS = `(select row_id,column_id,value from cork_tables.all_cells
  union all select row_id,column_id,value from public.cb_feed_values)`;

const label = z.string().trim().min(1).max(80);
const id = z.uuid();
export const filter = z.object({column: z.union([id, z.literal('name')]), op: z.enum(['contains','equals','blank','gt','lt']), value:z.string().max(400).default('')});
const kind = z.enum(KIND_IDS as [Kind, ...Kind[]]);
const options = z.array(z.string().trim().min(1).max(80)).max(50);
const offset = z.number().int().min(0).max(100_000).default(0);
export const queryGrid = z.object({table:id,offset, filters:z.array(filter).max(8).default([]), sortBy:z.union([id,z.literal('name')]).default('name'), descending:z.boolean().default(false),
  project:z.string().min(1).max(80).optional(), pins:z.boolean().default(true), row:id.optional()});
export const projectQuery = z.object({project:z.string().min(1).max(80),offset});
export const originalQuery = z.object({row:id});
export const originalsQuery = z.object({kind:z.enum(['column','person_fields']),offset});
export const linkSearch = z.object({row:id, term:z.string().trim().min(2).max(120)});
export const mutateGrid = z.discriminatedUnion('op', [
  z.object({op:z.literal('table'),label}),
  z.object({op:z.literal('column'),table:id,label,type:kind.default('text'),options:options.default([])}),
  z.object({op:z.literal('column_type'),table:id,column:id,type:kind,options:options.default([])}),
  z.object({op:z.literal('add'),table:id,name:z.string().trim().min(1).max(500),project:z.string().min(1).max(80).optional()}),
  z.object({op:z.literal('delete'),row:id}),
  z.object({op:z.literal('unlink'),row:id,link:id}),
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
  const db=pool();
  if (!(await db.query("select to_regclass('cork_tables.release_state') is not null as found")).rows[0]?.found) return false;
  return Boolean((await db.query("select 1 from cork_tables.release_state where singleton and mode<>'disabled'")).rowCount);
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
  await ensureFeedTables();
  const {rows} = await pool().query<{id:string;name:string;rows:{id:string;name:string;fields:{label:string;value:string;meta?:{table:string;column:string;type:string|null;options:string[]|null;legacy:string|null}}[]; imported:boolean; links:TableLink[]}[]}>(`
    select p.id,p.name,coalesce((select jsonb_agg(to_jsonb(item)) from (
      select r.id,r.name, (a.id is not null) as imported, coalesce((select jsonb_agg(
        jsonb_build_object('label',c.label,'value',v.value,'meta',jsonb_build_object('table',t.slug,'column',c.slug,'type',ct.type,'options',ct.options,'legacy',lc.type)) order by c.position,c.id)
        from cork_tables.all_cells v join cork_tables.all_columns c on c.id=v.column_id join cork_tables.tables t on t.id=c.table_id
        left join public.cb_column_types ct on ct.column_id=c.id left join public.cb_columns lc on lc.id=c.source_id
        where v.row_id=r.id and (not c.owner_only or r.account_id=$1)
      ),'[]'::jsonb) as fields,
      coalesce((select jsonb_agg(jsonb_build_object('id',l.id,'row',t.id,'name',t.name,'color',l.color) order by l.id)
        from cork_tables.all_links l join cork_tables.rows t on t.id=l.to_row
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
  if (result) {
    await showStructured(account, result.rows.flatMap(r=>r.fields.map(f=>({fixed:r.imported && (f.meta?.column==='people' || !!f.meta?.column.startsWith('legacy_')),
      many:false,value:f.value,set:(t:string)=>{f.value=t;}}))));
    for (const r of result.rows) {
      for (const f of r.fields) { if (f.meta && f.value) f.value=COLUMN_KINDS[resolveType(f.meta).type].show(f.value); delete f.meta; }
      r.fields=r.fields.filter(f=>f.value!=='');
    }
  }
  return result ? {...result, truncated:result.rows.length>100, rows:result.rows.slice(0,100)} : null;
}
export async function findLinkTargets(account: string, row: string, term: string) {
  // Your own rows link to each other. On a shared board, any member may also tie
  // one card to another on it, the same pair the link write accepts.
  const {rows} = await pool().query<{id:string;name:string;table:string}>(`
    select r.id,r.name,t.label as "table" from cork_tables.rows origin
    join cork_tables.rows r on r.id<>origin.id join cork_tables.tables t on t.id=r.table_id
    where origin.id=$2 and ${rowVisible('origin','$1')} and ${rowVisible('r','$1')} and strpos(lower(r.name),lower($3))>0
      and ((origin.account_id=$1 and r.account_id=$1) or exists (
        select 1 from cork_tables.legacy_rows o join cork_tables.legacy_rows x on x.family='item' and x.scope=o.scope
        join public.cb_board_members m on m.board_id=o.scope and m.account_id=$1
        where o.id=origin.id and o.family='item' and x.id=r.id))
      and not exists(select 1 from cork_tables.all_links l where l.from_row=origin.id and l.to_row=r.id)
    order by r.name,t.label,r.id limit 20`,[account,row,term]);
  return rows;
}
type Cell = {fixed:boolean; many:boolean; value:string; set:(text:string)=>void};
/** Lists and links are stored as JSON; show words. Returns the cells it changed, which are not typeable. */
async function showStructured(account: string, cells: Cell[]) {
  const found = cells.flatMap(c=>{
    const v = c.fixed ? parseStructured(c.value) : null;
    return v ? [{c,v}] : [];
  });
  const ids = [...new Set(found.flatMap(({v})=>Array.isArray(v) ? v.filter((x):x is string=>typeof x==='string') : []))];
  const names = new Map(ids.length ? (await pool().query<{id:string;name:string}>(`select i.id, left(split_part(coalesce(i.data->>'text',''), E'\\n', 1),120) as name
    from public.cb_items i join public.cb_board_members m on m.board_id=i.board_id where m.account_id=$1 and i.id=any($2)`,[account,ids])).rows
    .filter(r=>r.name).map(r=>[r.id,r.name] as const) : []);
  for (const {c,v} of found) c.set(c.many && Array.isArray(v) ? JSON.stringify(structuredItems(v,names)) : structuredText(v,names));
}
type Column = {id:string;label:string;slug:string;feed:boolean;type:Kind;options:string[];fixed:boolean;typeFixed:boolean};
// Imported columns the app owns: editing them here would break files, types or sync.
const APP_COLUMNS = ['kind','file_id','file_name','people','source'];
export async function tableColumns(db: Pick<PoolClient,'query'>, account: string, table: string): Promise<Column[]> {
  const {rows} = await db.query<{id:string;label:string;slug:string;position:number;tslug:string;type:string|null;options:string[]|null;legacy:string|null;choices:unknown;source:string|null;field:string|null}>(
    `select c.id,c.label,c.slug,c.position,t.slug as tslug,ct.type,ct.options,lc.type as legacy,to_jsonb(lc.options) as choices,f.source,f.config->>'field' as field
     from cork_tables.all_columns c join cork_tables.tables t on t.id=c.table_id
     left join public.cb_column_types ct on ct.column_id=c.id
     left join public.cb_columns lc on lc.id=c.source_id
     left join public.cb_feeds f on f.column_id=c.id
     where c.table_id=$1 and t.account_id=$2 order by c.position,c.id limit 80`,[table,account]);
  return rows.map(c=>{
    const fed = c.source ? SOURCES[c.source]?.types?.[c.field ?? ''] ?? {type:'text' as const} : null;
    const t = fed ? {type:fed.type as Kind, options:('options' in fed && fed.options) || []}
      : resolveType({table:c.tslug,column:c.slug,type:c.type,options:c.options,legacy:c.legacy,choices:c.choices});
    const fixed = c.position!==0 && (APP_COLUMNS.includes(c.slug) || (c.slug.startsWith('legacy_') && c.legacy!=='text'));
    return {id:c.id,label:c.label,slug:c.slug,feed:!!c.source,type:t.type,options:t.options,fixed,typeFixed:!!c.source || c.legacy==='relation' || c.slug==='people'};
  });
}
// Sort and compare keys by type. A value that doesn't fit its column's type is null, so it sorts last.
const asNumber = (e: string) => String.raw`case when ${e} ~ '^\s*[+-]?\$?\s*([0-9][0-9,]*(\.[0-9]*)?|\.[0-9]+)\s*%?\s*$' then regexp_replace(${e},'[$,%+\s]','','g')::numeric end`;
const asDate = (e: string) => String.raw`case when ${e} ~ '^\d{4}-\d{2}-\d{2}' then left(${e},10) end`;
// Matches what the checkbox type's clean() accepts as ticked.
const asChecked = (e: string) => `coalesce(lower(btrim(${e})) in ('true','yes','1'),false)`;
/** Tables where "All projects" also lists rows shared by other members. Custom tables stay the owner's. */
const SHARED_TABLES = ['people','items','tasks','quick_notes'];
/** A page holds 200 rows. The SQL editor passes `bulk` to read a whole table: no attachment or source details,
 *  and the database itself stops handing rows over past `bytes`. No request can set it. */
export async function readGrid(account: string, input: z.infer<typeof queryGrid>, bulk?: {rows:number; bytes:number}) {
  const limit = bulk ? Math.trunc(bulk.rows) : 200;
  const db = pool();
  await ensureFeedTables();
  const table = (await db.query<{slug:string}>('select slug from cork_tables.tables where id=$1 and account_id=$2',[input.table,account])).rows[0];
  if (!table) return null;
  if (input.project && !(await db.query('select 1 from public.cb_board_members where board_id=$1 and account_id=$2',[input.project,account])).rowCount) return null;
  const columns = await tableColumns(db,account,input.table);
  const params: unknown[] = [input.table,account];
  const bind = (v: unknown) => { params.push(v); return `$${params.length}`; };
  // Rows can belong to several members' tables, in a chosen project or across all of them.
  const everywhere = !input.project && SHARED_TABLES.includes(table.slug);
  const wide = !!input.project || everywhere;
  // Cells are gathered once into x, keyed by this table's column ids.
  const cell = (column: string) => `(x.j->>${bind(column)}::text)`;
  const sql: string[] = [];
  // Links pinned by GitHub sync repeat the Tasks table.
  // A link to one row shows it, whatever the table hides by default.
  if (!input.pins && !input.row && table.slug === 'items') sql.push(String.raw`not coalesce(a.payload->>'kind'='link' and a.payload->>'text' ~* 'https://github\.com/[^/\s]+/[^/\s]+/(issues|pull)/[0-9]+', false)`);
  for (const f of input.filters) {
    let expr = 'r.name', type = COLUMN_KINDS.text;
    if (f.column !== 'name') {
      const c = columns.find(c=>c.id===f.column);
      if (!c) return null;
      type = COLUMN_KINDS[c.type];
      expr = cell(f.column);
    }
    if (!type.ops.includes(f.op)) return null;
    if (type.sort === 'check') sql.push(f.op === 'blank' ? `not ${asChecked(expr)}` : asChecked(expr));
    else if (f.op === 'blank') sql.push(`coalesce(${expr}, '') in ('','[]')`);
    else if (f.op === 'contains') sql.push(`strpos(lower(${expr}),lower(${bind(f.value)})) > 0`);
    else if (type.sort === 'number' || type.sort === 'date') {
      // A half-typed number or date matches nothing.
      const value = type.clean(f.value, []);
      const cmp = f.op === 'gt' ? '>' : f.op === 'lt' ? '<' : '=';
      sql.push(!value ? `(${expr} is null and false)` : type.sort === 'number' ? `${asNumber(expr)} ${cmp} ${bind(value)}::numeric` : `${asDate(expr)} ${cmp} ${bind(value)}`);
    }
    else if (type.many) sql.push(`strpos(${expr}, to_json(${bind(f.value)}::text)::text) > 0`);
    else sql.push(`${expr} = ${bind(f.value)}`);
  }
  const dir = input.descending ? 'desc' : 'asc';
  let order = `r.name ${dir}`;
  if (input.sortBy !== 'name') {
    const c = columns.find(c=>c.id===input.sortBy);
    if (!c) return null;
    const e = cell(c.id), sort = COLUMN_KINDS[c.type].sort;
    const key = sort==='number' ? asNumber(e) : sort==='date' ? asDate(e) : sort==='check' ? asChecked(e)
      : sort==='option' && c.options.length ? `array_position(${bind(c.options)}::text[],${e})` : `lower(nullif(nullif(${e},''),'[]'))`;
    order = `${key} ${dir} nulls last`;
  }
  const client = await db.connect();
  try {
    await client.query('begin read only');
    await client.query("set local statement_timeout = '5s'");
    const peers = `(select id from cork_tables.tables where slug=(select slug from cork_tables.tables where id=$1))`;
    let where = `r.table_id=$1 and r.account_id=$2 and ${rowVisible('r','$2')}`;
    // The same test the project view uses: the row is on a project this account belongs to.
    const inProject = (which: string) => `exists (select 1 from cork_tables.project_rows pr join cork_tables.project_members m on m.project_id=pr.project_id
      where pr.row_id=r.id and m.account_id=$2 ${which})`;
    if (input.project) where = `r.table_id in ${peers} and ${inProject(`and pr.project_id=${bind(input.project)}`)} and ${rowVisible('r','$2')}`;
    else if (everywhere) where = `r.table_id in ${peers} and (r.account_id=$2 or ${inProject('')}) and ${rowVisible('r','$2')}`;
    // Other members' columns match ours by slug. The cell views are costly, so they
    // are read once for all the rows, never once per row.
    const columnMap = wide ? `theirs as materialized (select id,slug,owner_only from cork_tables.all_columns where table_id in ${peers}),
      mapped as materialized (select c.id,c.owner_only,m.id as mine from theirs c
        join cork_tables.all_columns m on m.table_id=$1 and m.slug=c.slug),` : '';
    const gathered = wide
      ? `select v.row_id, jsonb_object_agg(c.mine,v.value) as j from base b join ${CELLS} v on v.row_id=b.id
          join mapped c on c.id=v.column_id where (not c.owner_only or b.account_id=$2) group by v.row_id`
      : `select v.row_id, jsonb_object_agg(v.column_id,v.value) as j from base b join ${CELLS} v on v.row_id=b.id group by v.row_id`;
    if (input.row) where = `${where} and r.id=${bind(input.row)}`;
    const offsetBound = `${bind(String(input.offset))}::integer`;
    const SOURCE = `case when a.id is null then null else jsonb_strip_nulls(jsonb_build_object('family',a.family,'id',a.source_id,
        'board',case when a.family='item' then a.scope else a.payload->>'board_id' end,
        'kind',a.payload->>'kind','fileId',a.payload->>'fileId','fileName',a.payload->>'fileName',
        'github',a.payload->'github','attachments',a.payload->'attachments')) end`;
    const list = `
      with ${columnMap}
      base as materialized (select r.id,r.account_id from cork_tables.rows r where ${where}),
      x as materialized (${gathered})
      select r.id,r.name,(a.id is not null) as imported, (r.account_id=$2) as own,
      ${bulk ? 'null' : SOURCE} as source,
      coalesce(x.j,'{}'::jsonb) as cells,
      coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name)) from cork_tables.project_rows pr join cork_tables.projects p on p.id=pr.project_id join cork_tables.project_members pm on pm.project_id=p.id and pm.account_id=$2 where pr.row_id=r.id),'[]'::jsonb) as projects,
      coalesce((select jsonb_agg(jsonb_build_object('id',l.id,'row',t.id,'name',t.name,'color',l.color) order by l.id) from cork_tables.all_links l join cork_tables.rows t on t.id=l.to_row where l.from_row=r.id and (t.account_id=$2 or l.source_kind in ('task','board')) and ${rowVisible('t','$2')}),'[]'::jsonb) as links${bulk ? `, row_number() over (order by ${order}, r.id) as n` : ''}
      from base b join cork_tables.rows r on r.id=b.id left join cork_tables.legacy_rows a on a.id=r.id
        left join x on x.row_id=r.id
      ${sql.length ? `where ${sql.join(' and ')}` : ''}`;
    // Sizes are measured in the database, so rows past the budget never reach this process. The first
    // row over it comes back empty, as the sign that there was more.
    const page = bulk ? `with listed as (${list}),
      sized as (select l.*, octet_length(l.name)+octet_length(l.cells::text)+octet_length(l.projects::text)+octet_length(l.links::text)+100 as bytes from listed l),
      summed as (select s.*, sum(bytes) over (order by n) as total from sized s)
      select id, imported, own, source, total > ${Math.trunc(bulk.bytes)} as over, bytes::int as bytes,
        case when total > ${Math.trunc(bulk.bytes)} then '' else name end as name,
        case when total > ${Math.trunc(bulk.bytes)} then '{}'::jsonb else cells end as cells,
        case when total > ${Math.trunc(bulk.bytes)} then '[]'::jsonb else projects end as projects,
        case when total > ${Math.trunc(bulk.bytes)} then '[]'::jsonb else links end as links
      from summed where total - bytes <= ${Math.trunc(bulk.bytes)} order by n limit ${limit+1} offset ${offsetBound}`
      : `${list}
      order by ${order}, r.id limit ${limit+1} offset ${offsetBound}`;
    const {rows} = await client.query<{id:string,name:string,cells:Record<string,string>,projects:{id:string,name:string}[],links:TableLink[],imported:boolean,own:boolean,source:RowSource|null,over?:boolean,bytes?:number}>(page,params);
    const over = rows.some(r=>r.over);
    const shown = rows.filter(r=>!r.over).slice(0,limit) as ((typeof rows)[number] & {locked?:string[]})[];
    await showStructured(account, shown.flatMap(r=>columns.flatMap(c=>r.cells[c.id] ? [{fixed:r.imported && c.fixed,many:!!COLUMN_KINDS[c.type].many,value:r.cells[c.id],
      set:(t:string)=>{r.cells[c.id]=t; (r.locked??=[]).push(c.id);}}] : [])));
    return {columns, rows:shown, truncated:over || rows.length>limit, bytes:shown.reduce((n,r)=>n+(r.bytes??0),0)};
  } finally {
    try { await client.query('rollback'); client.release(); } catch { client.release(true); }
  }
}
type Source = {id:string;family:'item'|'task';scope:string;source_id:string;payload:any};
async function importedSource(db:PoolClient, account: string, row: string) {
  // Project members edit shared rows too; the write paths recheck membership.
  return (await db.query<Source>(`select a.id,a.family,a.scope,a.source_id,a.payload from cork_tables.legacy_rows a
    where a.id=$1 and exists (select 1 from cork_tables.legacy_access g where g.row_id=a.id and g.account_id=$2)`,[row,account])).rows[0];
}
const CONTACT_COLUMNS: Record<string,Exclude<keyof Contact,'custom'>> = {email:'email',company:'company',phone:'phone',role:'role',website:'website',notes:'description'};
const TASK_COLUMNS: Record<string,string> = {status:'status',due:'due',hard_due:'hardDue',notes:'notes'};
/** Without the triggers, an edit would not come back to this view, so refuse it. */
async function writeImported(db:PoolClient, account: string, source: Source, m: z.infer<typeof mutateGrid>, hooks:(()=>Promise<unknown>)[]) {
  if (!('row' in m)) return;
  const done = {id:source.id};
  const task = async (patch: Record<string,unknown>) => {
    const input = cleanTaskInput(patch,false);
    const saved = input && await updateTask(account,source.source_id,input,db);
    if (!saved) return;
    hooks.push(()=>afterTaskChange(account,saved,'updated'));
    return done;
  };
  // The membership row is locked for the write, so concurrent revocation
  // either wins first or waits. Merge a single contact key into current data.
  const item = async (patch: Record<string,unknown>, key?: Exclude<keyof Contact,'custom'>) => {
    const clean=cleanPatch(patch);
    const contact=key ? cleanContact(patch.contact) : undefined;
    if (key && !contact) return;
    const {f,contact: _contact,...rest}=clean;
    if (!key && !Object.keys(rest).length && !Object.keys(f ?? {}).length) return;
    const saved=(await db.query<{data:Item}>(`with allowed as materialized (
      select board_id from public.cb_board_members where board_id=$1 and account_id=$2 for key share
    ) update public.cb_items i set data=i.data || $4::jsonb
      || case when $5::jsonb is null then '{}'::jsonb else jsonb_build_object('f',jsonb_strip_nulls(coalesce(i.data->'f','{}') || $5::jsonb)) end
      || case when $6::text is null then '{}'::jsonb else jsonb_build_object('contact',
         (case when jsonb_typeof(i.data->'contact')='object' then i.data->'contact' else '{}'::jsonb end)
         || jsonb_build_object($6::text,$7::text)) end, updated_at=now()
      from allowed where i.board_id=allowed.board_id and i.id=$3 and ($6::text is null or i.data->>'kind'='contact') returning i.data`,
      [source.scope,account,source.source_id,JSON.stringify({...rest,updatedAt:new Date().toISOString()}),f?JSON.stringify(f):null,key??null,key?contact?.[key]:null])).rows[0];
    if (!saved) return;
    if (rest.text!==undefined) hooks.push(()=>liftTodo(account,source.scope,saved.data));
    return done;
  };
  if (m.op==='rename') return source.family==='task' ? task({title:m.name}) : item({text:m.name});
  if (m.op!=='cell') return;
  const column = (await db.query<{slug:string;position:number}>(`select c.slug,c.position from cork_tables.all_columns c
    join cork_tables.rows r on r.table_id=c.table_id where c.id=$1 and r.id=$2`,[m.column,source.id])).rows[0];
  if (!column) return;
  if (column.slug.startsWith('legacy_')) {
    const custom = (await db.query<{id:string}>(`select id from public.cb_columns where 'legacy_'||md5(id)=$1 and type='text' and scope=$2 and ($2<>'tasks' or account_id=$3)`,
      [column.slug, source.family==='task' ? 'tasks' : `board:${source.scope}`,account])).rows[0];
    if (!custom) return;
    return source.family==='task' ? task({fields:{[custom.id]:m.value || null}}) : item({f:{[custom.id]:m.value || null}});
  }
  if (column.position===0) {
    if (!(await db.query('select 1 from cork_tables.rows where id=$1 and account_id=$2',[source.id,account])).rowCount) return;
    // A blank clears a native cell, including its dependency on the source.
    if (m.value==='') {
      await db.query('delete from cork_tables.cells where row_id=$1 and column_id=$2',[source.id,m.column]);
      return done;
    }
    await db.query(`insert into cork_tables.cells(row_id,column_id,table_id,value) select r.id,$2,r.table_id,$3 from cork_tables.rows r where r.id=$1
      on conflict (row_id,column_id) do update set value=excluded.value`,[source.id,m.column,m.value]);
    return done;
  }
  if (source.family==='task') return Object.hasOwn(TASK_COLUMNS,column.slug) ? task({[TASK_COLUMNS[column.slug]]:m.value}) : undefined;
  if (column.slug==='original_text') return item({text:m.value});
  if (source.payload?.kind!=='contact' || !Object.hasOwn(CONTACT_COLUMNS,column.slug)) return;
  const key=CONTACT_COLUMNS[column.slug];
  return item({contact:{[key]:m.value}},key);
}
export async function writeGrid(account: string, m: z.infer<typeof mutateGrid>) {
  if (!tableDraftWritable()) return;
  const db=await pool().connect();
  const hooks:(()=>Promise<unknown>)[]=[];
  let result;
  try {
    await db.query('begin');
    const state=(await db.query<{mode:string}>("select mode from cork_tables.release_state where singleton and mode<>'disabled' for share")).rows[0];
    if (state && (await db.query('select 1 from public.cb_accounts where id=$1 for key share',[account])).rowCount)
      result=await writeGridInTransaction(db,account,m,state.mode==='live',hooks);
    // A refused write leaves nothing behind.
    await db.query(result ? 'commit' : 'rollback');
  } catch (err) {
    await db.query('rollback');
    if (err instanceof Refused) return;
    throw err;
  }
  finally { db.release(); }
  for (const run of hooks) await run();
  return result;
}
async function setType(db:PoolClient,column:string,type:Kind,choices:string[]) {
  await db.query(`insert into public.cb_column_types(column_id,type,options) values($1,$2,$3::jsonb)
    on conflict(column_id) do update set type=excluded.type,options=excluded.options`,[column,type,JSON.stringify(choices)]);
}
async function writeGridInTransaction(db:PoolClient,account:string,m:z.infer<typeof mutateGrid>,live:boolean,hooks:(()=>Promise<unknown>)[]) {
  await ensureFeedTables();
  let tags:{column:string;options:string[]}|undefined;
  if (m.op === 'cell') {
    const table = (await db.query<{table_id:string}>(`select r.table_id from cork_tables.rows r where r.id=$1 and (r.account_id=$2
      or exists (select 1 from cork_tables.legacy_access g where g.row_id=r.id and g.account_id=$2))`,[m.row,account])).rows[0];
    // A project view sends the viewer's column; the row's own table has the same slug.
    const columnId = table ? (await db.query<{id:string}>(`select t.id from cork_tables.all_columns c join cork_tables.all_columns t on t.slug=c.slug and t.table_id=$2
      where c.id=$1 and (t.id=c.id or exists (select 1 from cork_tables.tables x where x.id=c.table_id and x.account_id=$3)) limit 1`,[m.column,table.table_id,account])).rows[0]?.id : undefined;
    const owner = table && (await db.query<{account_id:string}>('select account_id from cork_tables.tables where id=$1',[table.table_id])).rows[0]?.account_id;
    const column = owner ? (await tableColumns(db,owner,table.table_id)).find(c=>c.id===columnId) : undefined;
    // The data feed owns its values.
    if (!column || column.feed) return;
    const value = COLUMN_KINDS[column.type].clean(m.value,column.options);
    if (value === null) return;
    m = {op:'cell',row:m.row,column:column.id,value};
    // A new tag becomes one of the column's choices, only for the table's owner and only once the cell is saved.
    const added = owner===account && column.type==='multi' ? parseItems(value).filter(x=>!column.options.includes(x)) : [];
    if (added.length) tags={column:column.id,options:[...column.options,...added].slice(0,50)};
  }
  if (m.op === 'column_type') {
    const column = (await tableColumns(db,account,m.table)).find(c=>c.id===m.column);
    if (!column || column.typeFixed) return;
    let choices = COLUMN_KINDS[m.type].options ? [...new Set(m.options)] : [];
    // No choices given: offer the values the column already holds.
    if (COLUMN_KINDS[m.type].options && !choices.length) {
      const held = (await db.query<{value:string}>(`select distinct value from ${CELLS} v where column_id=$1 and value<>'' order by value limit 200`,[m.column])).rows;
      choices = [...new Set(held.flatMap(h=>parseItems(h.value)))].filter(x=>x.length<=80).slice(0,50);
    }
    await setType(db,m.column,m.type,choices);
    return {id:m.column};
  }
  if (m.op==='delete') return deleteRow(db,account,m.row,live,hooks);
  if (m.op==='unlink') return unlinkRows(db,account,m.row,m.link,live,hooks);
  // Imported rows are edited through the app's own write paths, so both views
  // and the Google/GitHub sync hooks see one record.
  if ('row' in m) {
    const source = await importedSource(db,account,m.row);
    if (source) {
      const saved = live ? await writeImported(db,account,source,m,hooks) : undefined;
      if (saved && tags) await setType(db,tags.column,'multi',tags.options);
      return saved;
    }
    if ((await db.query('select 1 from cork_tables.legacy_rows where id=$1',[m.row])).rowCount) return;
  }
  if (m.op==='link') {
    const [from,to] = [await importedSource(db,account,m.from), await importedSource(db,account,m.to)];
    const imported = (await db.query('select count(*)::int as n from cork_tables.legacy_rows where id in ($1,$2)',[m.from,m.to])).rows[0].n;
    if (imported && (!live || imported!==Number(Boolean(from))+Number(Boolean(to)))) return;
    if (from && to && from.family==='item' && to.family==='item' && from.scope===to.scope && from.id!==to.id && live) {
      const exists = await db.query('select 1 from public.cb_links where board_id=$1 and from_id=$2 and to_id=$3',[from.scope,from.source_id,to.source_id]);
      if (exists.rowCount) return;
      const inserted=await db.query(`insert into public.cb_links(board_id,id,from_id,to_id,color)
        select board_id,$3,$4,$5,'red' from public.cb_board_members where board_id=$1 and account_id=$2
        for key share returning id`,[from.scope,account,randomUUID(),from.source_id,to.source_id]);
      return inserted.rowCount ? {id:m.from} : undefined;
    }
  }
  if (m.op==='add') {
    const table = (await db.query<{slug:string}>('select slug from cork_tables.tables where id=$1 and account_id=$2',[m.table,account])).rows[0];
    if (!table) return;
    if (m.project && !(await db.query('select 1 from public.cb_board_members where board_id=$1 and account_id=$2 for key share',[m.project,account])).rowCount) return;
    if (table.slug==='tasks') {
      if (!live) return;
      const task = await createTask(account,{title:m.name,src:'you',...(m.project ? {boardId:m.project} : {})},db);
      if (!task) return;
      hooks.push(()=>afterTaskChange(account,task,'created'));
      return (await db.query("select id from cork_tables.legacy_rows where family='task' and scope=$1 and source_id=$2",[account,task.id])).rows[0];
    }
    // People and Items are real records, so email, agents and projects see them.
    if (live && (table.slug==='people' || table.slug==='items')) return addItem(db,account,table.slug==='people' ? 'contact' : 'note',m.name,m.project);
    const made = (await db.query(`insert into cork_tables.rows(table_id,account_id,name) select id,account_id,$3 from cork_tables.tables where id=$1 and account_id=$2 returning id`,[m.table,account,m.name])).rows[0];
    if (made && m.project) await db.query('insert into cork_tables.project_rows(project_id,row_id) values($1,$2)',[m.project,made.id]);
    return made;
  }
  switch (m.op) {
    case 'table': return (await db.query(`insert into cork_tables.tables(account_id,label,slug) select $1::text,$2,$3 where (select count(*) from cork_tables.tables where account_id=$1)<100 on conflict do nothing returning id`,[account,m.label,slug(m.label)])).rows[0];
    case 'column': {
      if (slug(m.label).startsWith('legacy_')) return;
      await ensureFeedTables();
      const made = (await db.query(`insert into cork_tables.columns(table_id,label,slug) select id,$3,$4 from cork_tables.tables where id=$1 and account_id=$2 and (select count(*) from cork_tables.columns where table_id=$1)<80 on conflict do nothing returning id`,[m.table,account,m.label,slug(m.label)])).rows[0];
      if (made && m.type!=='text') await setType(db,made.id,m.type,COLUMN_KINDS[m.type].options ? [...new Set(m.options)] : []);
      return made;
    }
    case 'rename': return (await db.query(`update cork_tables.rows set name=$3,updated_at=now() where id=$1 and account_id=$2 returning id`,[m.row,account,m.name])).rows[0];
    case 'cell': {
      const saved = (await db.query(`insert into cork_tables.cells(row_id,column_id,table_id,value) select r.id,c.id,r.table_id,$4 from cork_tables.rows r join cork_tables.columns c using(table_id)
      where r.id=$1 and c.id=$2 and r.account_id=$3 on conflict (row_id,column_id) do update set value=excluded.value returning row_id as id`,[m.row,m.column,account,m.value])).rows[0];
      if (saved && tags) await setType(db,tags.column,'multi',tags.options);
      return saved;
    }
    case 'project': return (await db.query(`insert into cork_tables.project_rows(project_id,row_id) select p.project_id,r.id from cork_tables.rows r join cork_tables.project_members p on p.account_id=r.account_id
      where r.id=$1 and p.project_id=$2 and r.account_id=$3 on conflict do nothing returning row_id as id`,[m.row,m.project,account])).rows[0];
    case 'unshare': return (await db.query(`delete from cork_tables.project_rows p using cork_tables.rows r
      where r.id=p.row_id and p.row_id=$1 and p.project_id=$2 and r.account_id=$3 returning p.row_id as id`,[m.row,m.project,account])).rows[0];
    case 'quick_note': {
      if (m.project && !(await db.query('select 1 from public.cb_board_members where board_id=$1 and account_id=$2 for key share',[m.project,account])).rowCount) return;
        const table = (await db.query(`insert into cork_tables.tables(account_id,label,slug) values($1,'Quick notes','quick_notes') on conflict(account_id,slug) do nothing returning id`,[account])).rows[0] ??
          (await db.query(`select id from cork_tables.tables where slug='quick_notes' and account_id=$1`,[account])).rows[0];
        const col = (await db.query(`insert into cork_tables.columns(table_id,label,slug) values($1,'Note','note') on conflict(table_id,slug) do nothing returning id`,[table.id])).rows[0] ??
          (await db.query(`select id from cork_tables.columns where slug='note' and table_id=$1`,[table.id])).rows[0];
        const row = (await db.query(`insert into cork_tables.rows(table_id,account_id,name) values($1,$2,$3) returning id`,[table.id,account,m.name])).rows[0];
        await db.query(`insert into cork_tables.cells(row_id,column_id,table_id,value) values($1,$2,$3,$4)`,[row.id,col.id,table.id,m.note]);
        if (m.project) {
          const attached = await db.query(`insert into cork_tables.project_rows(project_id,row_id)
            select project_id,$1 from cork_tables.project_members where project_id=$2 and account_id=$3 returning row_id`,[row.id,m.project,account]);
          if (!attached.rowCount) throw Error('Project membership changed while saving note');
        }
      return {...row,table:table.id};
    }
    case 'link': return (await db.query(`insert into cork_tables.links(from_row,to_row) select a.id,b.id from cork_tables.rows a join cork_tables.rows b on a.account_id=b.account_id
      where a.id=$1 and b.id=$2 and a.account_id=$3 and a.id<>b.id and ${rowVisible('a','$3')} and ${rowVisible('b','$3')} on conflict do nothing returning from_row as id`,[m.from,m.to,account])).rows[0];
  }
}

async function addItem(db:PoolClient,account:string,kind:'contact'|'note',name:string,project?:string) {
  // With no project chosen, only a project nobody else is on: a new row never becomes visible to others by default.
  let board = project;
  if (!board) {
    board = (await privateProject(account,db))?.id;
    if (!board) return;
    // Hold off joins until commit, then look again: it must still be theirs alone.
    await db.query('select 1 from public.cb_boards where id=$1 for update',[board]);
    if ((await db.query('select 1 from public.cb_board_members where board_id=$1 and account_id<>$2',[board,account])).rowCount) return;
  }
  const sourceId = randomUUID();
  // Read on this connection: the pool may have none to spare while writes are in flight.
  const items = (await db.query<{data:Item}>('select data from public.cb_items where board_id=$1',[board])).rows.map(r=>r.data);
  const item = cleanNewItem(placeNew({items,links:[]},sourceId,{kind,text:name}));
  if (!item) return;
  const saved = await db.query(`insert into public.cb_items(board_id,id,data) select board_id,$3,$4::jsonb from public.cb_board_members
    where board_id=$1 and account_id=$2 for key share returning id`,[board,account,sourceId,JSON.stringify(item)]);
  if (!saved.rowCount) return;
  return (await db.query<{id:string}>("select id from cork_tables.legacy_rows where family='item' and scope=$1 and source_id=$2",[board,sourceId])).rows[0];
}
/** The oldest project the account owns alone, if any. */
export async function privateProject(account:string,db:Pick<PoolClient,'query'>=pool()) {
  return (await db.query<{id:string;name:string}>(`select b.id,b.name from public.cb_boards b
    join public.cb_board_members m on m.board_id=b.id and m.account_id=$1 and m.role='owner'
    where b.task_id is null and not exists (select 1 from public.cb_board_members o where o.board_id=b.id and o.account_id<>$1)
    order by b.created_at,b.id limit 1`,[account])).rows[0];
}
/** Thrown to roll back a write that could only half happen. */
class Refused extends Error {}
/**
 * The source record is locked, then the membership that allows the delete, both
 * until commit. Only the row's owner may discard its table-only values; for
 * anyone else they block the delete, as on the other delete paths.
 */
async function deleteRow(db:PoolClient,account:string,row:string,live:boolean,hooks:(()=>Promise<unknown>)[]) {
  const source = await importedSource(db,account,row);
  if (!source) {
    if ((await db.query('select 1 from cork_tables.legacy_rows where id=$1',[row])).rowCount) return;
    return (await db.query('delete from cork_tables.rows where id=$1 and account_id=$2 returning id',[row,account])).rows[0];
  }
  if (!live) return;
  const locked = source.family==='task'
    ? await db.query<{board:string|null}>('select board_id as board from public.cb_tasks where account_id=$1 and id=$2 for update',[source.scope,source.source_id])
    : await db.query<{board:string|null}>('select board_id as board from public.cb_items where board_id=$1 and id=$2 for update',[source.scope,source.source_id]);
  if (!locked.rows[0]) return;
  const board = locked.rows[0].board;
  if (board) {
    if (!(await db.query('select 1 from public.cb_board_members where board_id=$1 and account_id=$2 for key share',[board,account])).rowCount) return;
  } else if (source.scope!==account) return;
  if ((await db.query('select 1 from cork_tables.rows where id=$1 and account_id=$2',[row,account])).rowCount) {
    await db.query('delete from cork_tables.cells v using cork_tables.columns c where v.column_id=c.id and c.position=0 and v.row_id=$1',[row]);
    await db.query("delete from cork_tables.links where source_kind='native' and (from_row=$1 or to_row=$1)",[row]);
  }
  if (source.family==='task') {
    const task = await getTask(account,source.source_id,db);
    if (!task || !(await deleteTask(account,source.source_id,db))) throw new Refused();
    hooks.push(()=>deleteGoogleCopy(task));
    return {id:row};
  }
  const gone = (await db.query<{data:Item}>('delete from public.cb_items where board_id=$1 and id=$2 returning data',[source.scope,source.source_id])).rows[0];
  if (!gone) throw new Refused();
  const fileId = gone.data.fileId;
  if (fileId) hooks.push(()=>new BoardDbStore(pool(),source.scope).deleteFile(fileId));
  return {id:row};
}
async function unlinkRows(db:PoolClient,account:string,row:string,link:string,live:boolean,hooks:(()=>Promise<unknown>)[]) {
  const found = (await db.query<{source_kind:string;source_scope:string|null;source_id:string|null}>(
    'select source_kind,source_scope,source_id from cork_tables.all_links where id=$1 and from_row=$2',[link,row])).rows[0];
  if (!found) return;
  if (found.source_kind==='native') return (await db.query(`delete from cork_tables.links l using cork_tables.rows r
    where l.id=$1 and r.id=l.from_row and r.account_id=$2 returning l.id`,[link,account])).rows[0];
  if (!live) return;
  if (found.source_kind==='board') return (await db.query(`delete from public.cb_links l using public.cb_board_members m
    where m.board_id=l.board_id and m.account_id=$3 and l.board_id=$1 and l.id=$2 returning l.id`,[found.source_scope,found.source_id,account])).rows[0];
  // A task's link to its card: clear the task's card.
  const source = await importedSource(db,account,row);
  if (source?.family!=='task') return;
  const saved = await updateTask(account,source.source_id,{itemId:null},db);
  if (!saved) return;
  hooks.push(()=>afterTaskChange(account,saved,'updated'));
  return {id:link};
}

export type RowSource = {family:'item'|'task';id:string;board?:string;kind?:string;fileId?:string;fileName?:string;github?:TaskGithub;attachments?:TaskAttachment[]};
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

/** Where an old board address lands: the linked card's own row, else the table that has something in it. */
export async function boardLanding(project: string, item?: string) {
  const query = new URLSearchParams();
  const db = pool();
  const found = item ? (await db.query<{id:string;slug:string}>(`select r.id,t.slug from cork_tables.legacy_rows a
    join cork_tables.rows r on r.id=a.id join cork_tables.tables t on t.id=r.table_id
    where a.family='item' and a.scope=$1 and a.source_id=$2`,[project,item])).rows[0] : undefined;
  if (found) query.set('table',found.slug);
  else {
    const has = (await db.query<{tasks:boolean;items:boolean;people:boolean}>(`select
      exists(select 1 from public.cb_tasks where board_id=$1) as tasks,
      exists(select 1 from public.cb_items where board_id=$1 and data->>'kind'<>'contact') as items,
      exists(select 1 from public.cb_items where board_id=$1 and data->>'kind'='contact') as people`,[project])).rows[0];
    query.set('table',has.tasks ? 'tasks' : has.items ? 'items' : has.people ? 'people' : 'tasks');
  }
  query.set('project',project);
  if (found) query.set('row',found.id);
  return `/tables?${query}`;
}
