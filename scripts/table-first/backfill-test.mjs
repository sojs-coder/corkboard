import assert from 'node:assert/strict';
import fs from 'node:fs';
import pg from 'pg';
import { ensureSchema } from '../../src/lib/accounts/core.mjs';

if (process.env.CORK_TABLES_DISPOSABLE !== 'yes') throw Error('Disposable database required');
const socket = process.env.CORK_TABLES_SOCKET;
if (!socket || !socket.startsWith('/')) throw Error('Use a local socket directory');
const db = new pg.Client({host:socket,port:55441,user:'postgres',database:'postgres'});
const sql = (name)=>fs.readFileSync(new URL(name,import.meta.url),'utf8');
await db.connect();
try {
  await ensureSchema(db);
  await db.query(sql('schema.sql'));
  await db.query(`
    insert into cb_accounts(id,email,email_norm,password_hash) values ('a','a@example.test','a@example.test','fixture'),('b','b@example.test','b@example.test','fixture');
    insert into cb_boards(id,name,created_by) values ('alpha','Alpha','a'),('beta','Beta','b');
    insert into cb_board_members(board_id,account_id,role) values ('alpha','a','owner'),('alpha','b','editor'),('beta','b','owner');
    insert into cb_items(board_id,id,data) values
      ('alpha','contact','{"kind":"contact","text":"Alex","contact":{"email":"alex@example.test"},"x":42,"f":{"columnA":"met at demo"}}'),
      ('alpha','picture','{"kind":"photo","text":"Photo","fileId":"fileA","fileName":"demo.png"}'),
      ('beta','contact','{"kind":"contact","text":"Alex","contact":{"email":"another-alex@example.test"}}');
    insert into cb_links(board_id,id,from_id,to_id,color) values ('alpha','linkA','contact','picture','green');
    insert into cb_tasks(id,account_id,board_id,item_id,title,status,due,notes,google) values
      ('task','a','alpha','contact','Email Alex','doing','2027-01-03','Confirm plan','{"taskId":"fixture"}'),
      ('loose','b',null,null,'Private task','todo',null,'','null');
    insert into cb_columns(id,scope,account_id,name,type) values ('columnA','board:alpha','a','Tags','text');
    insert into cb_people_fields(account_id,person_key,fields) values ('a','alex','{"private_note":"do not share"}');
    insert into cb_files(board_id,id,name,mime,size,data) values ('alpha','fileA','demo.png','image/png',3, '\\x010203');
  `);
  const snapshot = async () => (await db.query(`select jsonb_build_object(
    'items',(select jsonb_agg(to_jsonb(i) order by board_id,id) from cb_items i),
    'tasks',(select jsonb_agg(to_jsonb(t) order by id) from cb_tasks t),
    'links',(select jsonb_agg(to_jsonb(l) order by id) from cb_links l),
    'files',(select jsonb_agg(to_jsonb(f) order by id) from cb_files f),
    'fields',(select jsonb_agg(to_jsonb(p) order by account_id,person_key) from cb_people_fields p)) as src`)).rows[0].src;
  const before = await snapshot();
  await db.query(sql('backfill.sql'));
  const imported = await db.query('select id,name,account_id from cork_tables.rows order by account_id,name');
  assert.equal(imported.rowCount,5);
  assert.deepEqual(imported.rows.map(r=>r.name),['Alex','Email Alex','Photo','Alex','Private task']);
  const vals = (await db.query('select value from cork_tables.cells order by value')).rows.map(r=>r.value);
  for (const value of ['met at demo','fileA','alex@example.test','another-alex@example.test','2027-01-03','doing']) assert.ok(vals.includes(value),value);
  assert.ok(!vals.includes('do not share'));
  const scalar = async (q)=>(await db.query(q)).rows[0].n;
  assert.equal(await scalar('select count(*)::int as n from cork_tables.project_rows'),4);
  assert.equal(await scalar("select count(*)::int as n from cork_tables.links where color='green'"),1);
  assert.equal(await scalar("select count(*)::int as n from cork_tables.links where color is null"),1);
  assert.equal(await scalar("select count(*)::int as n from cork_tables.legacy_fields where family='person_fields'"),1);
  assert.equal(await scalar("select (payload->>'x')::int as n from cork_tables.legacy_rows where scope='alpha' and source_id='contact'"),42);
  await db.query(sql('backfill.sql'));
  assert.deepEqual((await db.query('select id,name,account_id from cork_tables.rows order by account_id,name')).rows,imported.rows);
  assert.deepEqual(await snapshot(),before);
  // A broken source board should make the whole copy roll back, including its archive record.
  await db.query("insert into cb_boards(id,name,created_by) values ('orphan','Orphan','a'); insert into cb_items values ('orphan','broken','{}',now())");
  await assert.rejects(db.query(sql('backfill.sql')), /no mapped owner/);
  await db.query('rollback');
  assert.equal(await scalar("select count(*)::int as n from cork_tables.legacy_rows where scope='orphan'"),0);
  console.log('Backfill: 5 records, 4 project links, 2 row links; fixture sources untouched, stable IDs on rerun and rollback on missing owner.');
} finally { await db.end(); }
