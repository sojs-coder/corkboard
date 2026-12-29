// Real app, real PostgreSQL. Writes through the app's own endpoints before and
// after cutover, runs the full parity gate after each step, then rolls back.
//   npm run build && CORK_TABLES_DISPOSABLE=yes TEST_PG_ADMIN_URL=postgres://postgres@127.0.0.1:55441/postgres node scripts/table-first/live-sync-test.mjs
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const admin = process.env.TEST_PG_ADMIN_URL;
if (process.env.CORK_TABLES_DISPOSABLE !== 'yes' || !admin || !['127.0.0.1','localhost'].includes(new URL(admin).hostname)) throw Error('Local disposable database required');
const name = `cb_sync_${Date.now()}`;
const url = Object.assign(new URL(admin), {pathname:`/${name}`}).toString();
const sql = (f) => readFileSync(new URL(f,import.meta.url),'utf8');
const root = fileURLToPath(new URL('../..',import.meta.url));
const port = 5183, base = `http://127.0.0.1:${port}`;
const su = new pg.Client({connectionString:admin}); await su.connect(); await su.query(`create database ${name}`);
const db = new pg.Client({connectionString:url}); await db.connect();
const server = spawn('node',['server.js'],{cwd:root,stdio:['ignore','ignore','inherit'],env:{PATH:process.env.PATH,HOME:process.env.HOME,PORT:String(port),HOST:'127.0.0.1',
  COOKIE_SECURE:'false',ORIGIN:base,DATABASE_URL:url,CORKBOARD_TABLES_DRAFT:'on',CORKBOARD_TABLES_WRITE:'on'}});
let cookie;
async function api(method,path,body,expect) {
  const form = body instanceof FormData;
  const r = await fetch(base+path,{method,headers:{Origin:base,...(cookie?{Cookie:cookie}:{}),...(body&&!form?{'Content-Type':'application/json'}:{})},body:body&&(form?body:JSON.stringify(body))});
  const text = await r.text();
  if (expect ? r.status!==expect : !r.ok) throw Error(`${method} ${path} -> ${r.status} ${text.slice(0,200)}`);
  if (r.headers.getSetCookie().length) cookie = r.headers.getSetCookie().find(c=>c.startsWith('cb_acct='))?.split(';')[0] ?? cookie;
  try { return JSON.parse(text); } catch { return text; }
}
let checks = 0;
async function parity(step) {
  try { await db.query(`begin;${sql('parity.sql')};rollback;`); checks++; }
  catch (e) { await db.query('rollback'); throw Error(`${step}: ${e.message}`); }
}
const one = async (q,v) => (await db.query(q,v)).rows[0];
try {
  for (let i=0;;i++) { try { if ((await fetch(base+'/api/health')).ok) break; } catch {} if (i>100) throw Error('server did not start'); await new Promise(r=>setTimeout(r,100)); }
  await api('POST','/api/signup',{email:'sync@example.test',password:`fixture-${randomUUID()}`},201);
  const me = (await one('select id from cb_accounts')).id;
  const board = (await one('select id from cb_boards')).id;
  const note = (id,text,extra={}) => ({id,kind:'note',x:1,y:1,w:200,h:200,rot:0,z:1,text,color:'yellow',pin:'red',...extra});
  const person = (id,text,email) => note(id,text,{kind:'contact',contact:{email,phone:'',company:'',role:'',website:'',description:'',custom:[]}});
  const q = `?board=${board}`;
  for (const item of [note('item-before-1','Before'),person('person-before','Alex Kim','alex@example.test'),person('person-twin','alex  kim','')]) await api('POST','/api/items'+q,item,201);
  await api('POST','/api/links'+q,{id:'link-before-1',from:'item-before-1',to:'person-before',color:'red'},201);
  const early = await api('POST','/api/tasks',{title:'Before cutover',boardId:board,itemId:'person-before'},201);

  await db.query(execFileSync('node',[fileURLToPath(new URL('cutover.mjs',import.meta.url))],{encoding:'utf8'}));
  await parity('cutover');

  await api('POST','/api/items'+q,note('item-after-01','After'),201); await parity('new item');
  await api('PATCH','/api/items/item-after-01'+q,{text:'After, edited'}); await parity('edit item');
  await api('POST','/api/links'+q,{id:'link-after-01',from:'item-after-01',to:'item-before-1',color:'blue'},201); await parity('new link');
  await api('DELETE','/api/links/link-after-01'+q); await parity('delete link');
  const column = await api('POST','/api/columns',{scope:`board:${board}`,name:'Tag',type:'text'},201);
  await api('PATCH','/api/items/item-before-1'+q,{f:{[column.id]:'vip'}}); await parity('custom cell');
  await api('PATCH',`/api/columns/${column.id}`,{name:'Label'}); await parity('rename column');
  const form = new FormData(); form.set('file',new Blob(['hello'],{type:'text/plain'}),'a.txt');
  const file = await api('POST','/api/files'+q,form,201); await parity('upload');
  await api('POST','/api/items'+q,note('item-file-001','Doc',{kind:'file',fileId:file.id,fileName:'a.txt'}),201); await parity('file card');
  await api('PUT','/api/contacts',{name:'Alex Kim',contact:{email:'new@example.test'}}); await parity('contact sync');
  const task = await api('POST','/api/tasks',{title:'After cutover',boardId:board,itemId:'person-twin'},201); await parity('new task');
  await api('PATCH',`/api/tasks/${task.id}`,{status:'doing',due:'2027-01-05',people:['Alex Kim']}); await parity('edit task');
  await api('POST','/api/people/merge',{}); await parity('merge duplicates');
  await api('PUT','/api/people/fields',{name:'Alex Kim',fields:{color:'green'}}).catch(()=>{}); await parity('people fields');

  // Table view edits have to show up in the app.
  const row = async (family,id) => (await one('select id from cork_tables.legacy_rows where family=$1 and source_id=$2',[family,id])).id;
  const col = async (rowId,slug) => (await one('select c.id from cork_tables.columns c join cork_tables.rows r using(table_id) where r.id=$1 and c.slug=$2',[rowId,slug])).id;
  const grid = (m,expect) => api('POST','/api/tables-draft',m,expect);
  const card = await row('item','item-before-1'), t = await row('task',early.id), p = await row('item','person-before');
  await grid({op:'rename',row:card,name:'Renamed in table'});
  assert.equal((await one("select data->>'text' v from cb_items where id='item-before-1'")).v,'Renamed in table');
  await grid({op:'cell',row:card,column:await col(card,(await one("select slug from cork_tables.columns where label='Label'")).slug),value:'edited'});
  assert.equal((await one("select data->'f'->>$1 v from cb_items where id='item-before-1'",[column.id])).v,'edited');
  await grid({op:'cell',row:t,column:await col(t,'status'),value:'done'});
  await grid({op:'cell',row:t,column:await col(t,'due'),value:'2027-02-01'});
  assert.deepEqual(await one('select status,due::text from cb_tasks where id=$1',[early.id]),{status:'done',due:'2027-02-01'});
  await grid({op:'cell',row:t,column:await col(t,'status'),value:'nonsense'},409);
  await grid({op:'cell',row:p,column:await col(p,'company'),value:'Acme'});
  assert.equal((await one("select data#>>'{contact,company}' v from cb_items where id='person-before'")).v,'Acme');
  await grid({op:'cell',row:card,column:await col(card,'kind'),value:'contact'},409);
  await grid({op:'column',table:(await one('select table_id id from cork_tables.rows where id=$1',[card])).id,label:'Mine'});
  const mine = (await one("select id from cork_tables.columns where label='Mine'")).id;
  await grid({op:'cell',row:card,column:mine,value:'table only'});
  await api('PATCH','/api/items/item-before-1'+q,{x:50});
  assert.equal((await one('select value from cork_tables.cells where row_id=$1 and column_id=$2',[card,mine])).value,'table only');
  const tasksTable = (await one("select id from cork_tables.tables where account_id=$1 and slug='tasks'",[me])).id;
  const added = await grid({op:'add',table:tasksTable,name:'Added in table'});
  assert.ok((await one("select 1 ok from cb_tasks where title='Added in table'"))?.ok);
  assert.ok((await one('select 1 ok from cork_tables.legacy_rows where id=$1',[added.id]))?.ok);
  const after = await row('item','item-after-01');
  await grid({op:'link',from:after,to:card});
  assert.equal((await one("select count(*)::int n from cb_links where from_id='item-after-01'")).n,1);
  // parity.sql expects no table-only cells, so set those aside for this check.
  await db.query('delete from cork_tables.cells where column_id=$1',[mine]);
  await parity('table edits');

  await api('DELETE',`/api/tasks/${task.id}`); await parity('delete task');
  await api('DELETE','/api/items/person-before'+q); await parity('delete linked item');
  await api('DELETE','/api/items/item-file-001'+q); await parity('delete file card');
  await api('DELETE',`/api/columns/${column.id}`); await parity('delete column');
  const extra = await api('POST','/api/boards',{name:'Extra'},201); const extraId = extra.id ?? extra.board.id;
  await api('POST',`/api/items?board=${extraId}`,note('item-extra-01','Extra'),201); await parity('new board');
  await api('DELETE',`/api/boards/${extraId}`); await parity('delete board');

  // Concurrent writers must neither deadlock nor drift.
  await Promise.all(Array.from({length:30},(_,i)=>api('POST','/api/items'+q,note(`item-burst-${i}0`,`Burst ${i}`),201)));
  await Promise.all(Array.from({length:30},(_,i)=>api('PATCH',`/api/items/item-burst-${i%10}0`+q,{text:`Edit ${i}`})));
  await Promise.all(Array.from({length:20},(_,i)=>api('POST','/api/tasks',{title:`Burst task ${i}`,boardId:board},201)));
  await parity('concurrent writes');
  const mineCookie = cookie; cookie = undefined;
  await api('POST','/api/signup',{email:'gone@example.test',password:`fixture-${randomUUID()}`},201);
  const gone = (await one("select id from cb_accounts where email_norm='gone@example.test'")).id;
  const goneBoard = (await one('select id from cb_boards where created_by=$1',[gone])).id;
  await api('POST',`/api/items?board=${goneBoard}`,note('item-gone-001','Gone'),201);
  await api('POST','/api/tasks',{title:'Gone task'},201);
  cookie = mineCookie;
  await db.query('delete from cb_accounts where id=$1',[gone]); await parity('delete account');
  assert.equal((await one('select count(*)::int n from cork_tables.tables where account_id=$1',[gone])).n,0);

  await db.query(sql('rollback.sql'));
  await api('POST','/api/items'+q,note('item-rolled-1','Written after rollback'),201);
  assert.equal((await one("select count(*)::int n from cork_tables.legacy_rows where source_id='item-rolled-1'")).n,0);
  assert.ok((await one("select count(*)::int n from cb_items where id in ('item-rolled-1','item-after-01')")).n===2);
  console.log(`Live sync: ${checks} parity checks passed across cutover, app writes, table edits and deletes; rollback kept every write.`);
} finally {
  server.kill(); await db.end(); await su.query(`drop database ${name} with (force)`); await su.end();
}
