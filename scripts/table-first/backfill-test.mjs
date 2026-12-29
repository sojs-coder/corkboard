import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { verifyObjectLengths } from './verify-object-storage.mjs';
import pg from 'pg';
import { ensureSchema } from '../../src/lib/accounts/core.mjs';

if (process.env.CORK_TABLES_DISPOSABLE !== 'yes') throw Error('Disposable database required');
const socket = process.env.CORK_TABLES_SOCKET;
if (!socket || !socket.startsWith('/')) throw Error('Use a local socket directory');
const db = new pg.Client({host:socket,port:55441,user:'postgres',database:'postgres'});
const sql = (name)=>fs.readFileSync(new URL(name,import.meta.url),'utf8');
const apply = () => db.query(sql('backfill.sql').replace(/commit;\s*$/,()=>sql('parity.sql')+'\ncommit;'));
await db.connect();
try {
  await ensureSchema(db);
  await db.query(`
    insert into cb_accounts(id,email,email_norm,password_hash) values ('a','a@example.test','a@example.test','fixture'),('b','b@example.test','b@example.test','fixture');
    insert into cb_boards(id,name,created_by) values ('fixture-alpha','Alpha','a'),('fixture-beta','Beta','b');
    insert into cb_board_members(board_id,account_id,role) values ('fixture-alpha','a','owner'),('fixture-alpha','b','editor'),('fixture-beta','b','owner');
    insert into cb_items(board_id,id,data) values
      ('fixture-alpha','contact','{"kind":"contact","text":"Alex","contact":{"email":"alex@example.test"},"x":42,"f":{"columnA":"met at demo"}}'),
      ('fixture-alpha','picture','{"kind":"photo","text":"Photo","fileId":"file-fixture-a","fileName":"demo.png"}'),
      ('fixture-beta','contact','{"kind":"contact","text":"Alex","contact":{"email":"another-alex@example.test"}}');
    insert into cb_links(board_id,id,from_id,to_id,color) values ('fixture-alpha','linkA','contact','picture','green'),('fixture-alpha','linkB','contact','picture','red'),('fixture-alpha','linkSelf','contact','contact','blue');
    insert into cb_tasks(id,account_id,board_id,item_id,title,status,due,notes,google) values
      ('task','a','fixture-alpha','contact','Email Alex','doing','2027-01-03','Confirm plan','{"taskId":"fixture"}'),
      ('loose','b',null,null,'Private task','todo',null,'','null');
    insert into cb_columns(id,scope,account_id,name,type) values ('columnA','board:fixture-alpha','b','Tags','text'),('taskCol','tasks','a','Priority','select');
    update cb_tasks set fields='{"taskCol":["high",true]}', attachments='[{"name":"demo.png","boardId":"fixture-alpha","fileId":"file-fixture-a"}]' where id='task';
    insert into cb_people_fields(account_id,person_key,fields) values ('a','alex','{"private_note":"do not share"}');
    insert into cb_files(board_id,id,name,mime,size,data) values ('fixture-alpha','file-fixture-a','demo.png','image/png',3, '\\x010203');
  `);
  const snapshot = async () => (await db.query(`select jsonb_build_object(
    'items',(select jsonb_agg(to_jsonb(i) order by board_id,id) from cb_items i),
    'tasks',(select jsonb_agg(to_jsonb(t) order by id) from cb_tasks t),
    'links',(select jsonb_agg(to_jsonb(l) order by id) from cb_links l),
    'files',(select jsonb_agg(to_jsonb(f) order by id) from cb_files f),
    'fields',(select jsonb_agg(to_jsonb(p) order by account_id,person_key) from cb_people_fields p)) as src`)).rows[0].src;
  const before = await snapshot();
  const rehearsal=execFileSync(process.execPath,[fileURLToPath(new URL('rehearsal.mjs',import.meta.url))],{encoding:'utf8'});
  const simulated=await db.query(rehearsal);
  assert.deepEqual(simulated.at(-1).rows,[{result:'CLEAN',tables_absent:true,read_absent:true}]);
  assert.equal((await db.query("select to_regnamespace('cork_tables') is null and to_regnamespace('cork_read') is null as absent")).rows[0].absent,true);
  assert.deepEqual(await snapshot(),before);
  await db.query(sql('schema.sql'));
  await apply();
  const imported = await db.query('select id,name,account_id from cork_tables.rows order by account_id,name');
  assert.equal(imported.rowCount,5);
  assert.deepEqual(imported.rows.map(r=>r.name),['Alex','Email Alex','Photo','Alex','Private task']);
  const vals = (await db.query('select value from cork_tables.all_cells order by value')).rows.map(r=>r.value);
  for (const value of ['met at demo','file-fixture-a','alex@example.test','another-alex@example.test','2027-01-03','doing','["high", true]']) assert.ok(vals.includes(value),value);
  assert.ok(!vals.includes('do not share'));
  const scalar = async (q)=>(await db.query(q)).rows[0].n;
  assert.equal(await scalar('select count(*)::int as n from cork_tables.project_rows'),4);
  assert.equal(await scalar("select count(*)::int as n from cork_tables.all_links where color='green'"),1);
  assert.equal(await scalar("select count(*)::int as n from cork_tables.all_links where source_kind='board'"),3);
  assert.equal(await scalar("select count(*)::int as n from cork_tables.all_links where color is null"),1);
  assert.equal(await scalar('select count(*)::int as n from cork_tables.legacy_file_refs'),2);
  assert.equal(await scalar("select count(*)::int as n from cork_tables.legacy_access where account_id='b' and project_id='fixture-alpha'"),3);
  await db.query("begin; delete from cork_tables.links where source_id='linkB'");
  await assert.rejects(db.query(sql('parity.sql')), /Migration parity check failed/);
  await db.query('rollback');
  assert.equal(await scalar("select count(*)::int as n from cork_tables.legacy_fields where family='person_fields'"),1);
  assert.equal(await scalar("select (payload->>'x')::int as n from cork_tables.legacy_rows where scope='fixture-alpha' and source_id='contact'"),42);
  await apply();
  assert.deepEqual((await db.query('select id,name,account_id from cork_tables.rows order by account_id,name')).rows,imported.rows);
  assert.deepEqual(await snapshot(),before);
  // A broken source board should make the whole copy roll back, including its archive record.
  await db.query("insert into cb_boards(id,name,created_by) values ('orphan','Orphan','a'); insert into cb_items values ('orphan','broken','{}',now())");
  await assert.rejects(apply(), /no mapped owner/);
  await db.query('rollback');
  assert.equal(await scalar("select count(*)::int as n from cork_tables.legacy_rows where scope='orphan'"),0);
  const stats=await verifyObjectLengths([{board_id:'fixture',id:'correct',size:'4'},{board_id:'fixture',id:'missing',size:'3'},{board_id:'fixture',id:'short',size:'5'},{board_id:'fixture',id:'failure',size:'9'}],async (key)=>{
    if (key.endsWith('failure')) throw Error('synthetic timeout');
    return key.endsWith('missing') ? new Response(null,{status:404}) : new Response(null,{headers:{'Content-Length':'4'}});
  });
  assert.deepEqual(stats,{checked:4,missing:1,badLength:1,errors:1});
  console.log('Backfill: 5 records, 4 project links, 4 row links; fixture sources untouched, stable IDs on rerun and rollback on missing owner.');
} finally { await db.end(); }
