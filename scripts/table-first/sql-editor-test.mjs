// The SQL editor against a disposable app and database (after cutover.mjs).
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';

const base = new URL(process.env.CORK_TABLES_APP ?? 'http://127.0.0.1:5181');
const url = process.env.DATABASE_URL;
const local = (u) => ['localhost','127.0.0.1'].includes(new URL(u).hostname);
if (process.env.CORK_TABLES_DISPOSABLE !== 'yes' || !url || !local(base.href) || !local(url)) throw Error('Use a disposable local app and database');
const db = new pg.Client({connectionString:url});
await db.connect();
const suffix = randomUUID().slice(0,8);
async function call(path, {cookie, body, origin=base.origin}={}) {
  const r = await fetch(new URL(path,base),{method:'POST',headers:{Origin:origin,'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},body:JSON.stringify(body)});
  return {status:r.status,data:await r.json().catch(()=>null),headers:r.headers};
}
async function signup(name) {
  const email = `${name}-${suffix}@example.test`;
  const r = await call('/api/signup',{body:{email,password:`fixture-only-${suffix}`}});
  assert.equal(r.status,201);
  const id = (await db.query('select id from cb_accounts where email_norm=$1',[email])).rows[0].id;
  return {id, cookie:r.headers.getSetCookie().find(c=>c.startsWith('cb_acct=')).split(';')[0]};
}
try {
  const a = await signup('sql-owner'), b = await signup('sql-member'), out = await signup('sql-outsider');
  const shared = (await call('/api/boards',{cookie:a.cookie,body:{name:'Shared'}})).data.id;
  const secret = (await call('/api/boards',{cookie:a.cookie,body:{name:'Secret'}})).data.id;
  await db.query("insert into cb_board_members(board_id,account_id,role) values($1,$2,'editor')",[shared,b.id]);
  await call('/api/tasks',{cookie:a.cookie,body:{title:'Shared task',boardId:shared}});
  await call('/api/tasks',{cookie:a.cookie,body:{title:'Secret task',boardId:secret}});
  await call('/api/tasks',{cookie:a.cookie,body:{title:'Loose task'}});
  const sql = (who, text) => call('/api/sql',{cookie:who.cookie,body:{sql:text}});
  const names = async (who, text='select name from tasks order by name') => { const r = await sql(who,text); assert.equal(r.status,200,JSON.stringify(r.data)); return r.data.rows.map(x=>x[0]); };

  assert.deepEqual(await names(a),['Loose task','Secret task','Shared task']);
  assert.deepEqual(await names(b),['Shared task']);
  assert.deepEqual(await names(out),[]);
  assert.deepEqual(await names(b,'select name from cork_read.rows order by name'),['Shared task']);
  assert.deepEqual(await names(a,"select name from tasks where status='todo' and projects='Secret';"),['Secret task']);
  const listed = (await sql(a,'')).data.tables.find(t=>t.name==='tasks').columns;
  assert.ok(listed.includes('status') && listed.includes('due'));

  // Nothing typed reaches past the views, changes anything, or runs a second statement.
  for (const text of [
    'select * from cb_accounts','select * from public.cb_tasks','select * from cork_tables.rows','select * from cork_tables.readers',
    "delete from tasks", "update cork_read.rows set name='x'", 'drop view tasks', 'create table x(a int)',
    'with d as (delete from cork_read.rows returning 1) select * from d',
    'select 1; select * from cb_accounts', 'select 1; commit; set role postgres', 'set role postgres', 'set session authorization postgres',
    'select * from tasks for update', "select lo_create(0)", "select pg_read_file('postgresql.conf')", "select rolpassword from pg_authid",
    "select nextval('x')",
    "select set_config('role','postgres',false)", "select set_config('session_authorization','postgres',false)",
    "select query_to_xml('select * from public.cb_accounts',true,false,'')",
  ]) {
    const r = await sql(b,text);
    assert.equal(r.status,400,text+' '+JSON.stringify(r.data));
  }
  // Settings changed by one query are gone with its connection.
  await sql(b,"select set_config('search_path','public',false)");
  assert.deepEqual(await names(b),['Shared task']);
  assert.equal((await call('/api/sql',{body:{sql:'select 1'}})).status,401);
  assert.equal((await call('/api/sql',{cookie:a.cookie,origin:'https://elsewhere.test',body:{sql:'select 1'}})).status,403);
  assert.match((await sql(a,'select pg_sleep(20)')).data.error,/too long/);
  // Leaving the project takes the rows away on the next query.
  await db.query('delete from cb_board_members where board_id=$1 and account_id=$2',[shared,b.id]);
  assert.deepEqual(await names(b),[]);
  assert.equal(await (await db.query("select count(*)::int n from cb_tasks where account_id=$1",[a.id])).rows[0].n,3);
  console.log('ok: sql editor');
} finally { await db.end(); }
