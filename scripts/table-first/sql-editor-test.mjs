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
  const schema = async () => (await db.query(`select (select count(*) from pg_roles) roles, (select count(*) from pg_class) relations,
    (select count(*) from pg_namespace) namespaces`)).rows[0];
  assert.equal((await sql(a,'')).status,200); // the app creates its own feed tables on first use
  const before = await schema();

  assert.deepEqual(await names(a),['Loose task','Secret task','Shared task']);
  assert.deepEqual(await names(b),['Shared task']);
  assert.deepEqual(await names(out),[]);
  assert.deepEqual(await names(a,"-- mine\nselect name from tasks where status='todo' and projects='Secret';"),['Secret task']);
  assert.deepEqual(await names(a,"with t as (select * from TASKS) select count(*) from t"),['3']);
  const listed = (await sql(a,'')).data.tables.find(t=>t.name==='tasks').columns;
  assert.ok(listed.includes('status') && listed.includes('due'));
  assert.deepEqual((await sql(a,'select 1 as x, 2 as x')).data.rows,[['1','2']]);

  // Only queries run, and there is nothing outside the copied rows to reach.
  for (const text of [
    'select * from cb_accounts','select * from pg_catalog.pg_roles','select * from cork_tables.rows',
    'delete from tasks','drop table tasks','update tasks set name=1','insert into tasks(name) values(1)','create table x(a)',
    "attach '/etc/passwd' as z","/* x */ attach ':memory:' as z",'pragma database_list',"vacuum into '/tmp/x'",'begin',
    'with d as (select 1) delete from tasks',"select load_extension('x')","select readfile('/etc/passwd')",
  ]) {
    const r = await sql(b,text);
    assert.equal(r.status,400,text+' '+JSON.stringify(r.data));
  }
  // A second statement is never run.
  assert.deepEqual(await names(b,'select name from tasks; delete from tasks'),['Shared task']);
  assert.deepEqual(await names(b,"select file from pragma_database_list"),['']);

  // Result, memory and time budgets.
  const big = await sql(a,'with recursive n(i) as (select 1 union all select i+1 from n where i<100000) select i from n');
  assert.equal(big.data.rows.length,500); assert.equal(big.data.truncated,true);
  const wide = await sql(a,"with recursive n(i) as (select 1 union all select i+1 from n where i<1000) select printf('%.*c',100000,'x') from n");
  assert.equal(wide.data.truncated,true); assert.ok(JSON.stringify(wide.data).length < 2_300_000);
  assert.equal((await sql(a,'select length(hex(zeroblob(900000000)))')).status,400);
  assert.equal((await sql(a,'select length(hex(randomblob(400000000)))')).status,400);
  assert.equal((await sql(a,'select 1')).status,200);
  assert.match((await sql(a,'with recursive n(i) as (select 1 union all select i+1 from n) select count(*) from n')).data.error,/too long/);

  assert.equal((await call('/api/sql',{body:{sql:'select 1'}})).status,401);
  assert.equal((await call('/api/sql',{cookie:a.cookie,origin:'https://elsewhere.test',body:{sql:'select 1'}})).status,403);
  // What is copied out of Postgres for one query is capped too.
  await db.query("update cb_tasks set notes=repeat('x',11000000) where account_id=$1 and title='Loose task'",[a.id]);
  assert.match((await sql(a,'select name from tasks')).data.error,/too much/);
  // Many middling rows add up to the same stop, and just under it still runs.
  await db.query("update cb_tasks set notes=repeat('x',2900000) where account_id=$1",[a.id]);
  assert.match((await sql(a,'select name from tasks')).data.error,/too much/);
  await db.query("update cb_tasks set notes=repeat('x',2000000) where account_id=$1",[a.id]);
  assert.equal((await names(a)).length,3);
  // Leaving the project takes the rows away on the next query.
  await db.query('delete from cb_board_members where board_id=$1 and account_id=$2',[shared,b.id]);
  assert.deepEqual(await names(b),[]);
  assert.equal((await db.query("select count(*)::int n from cb_tasks where account_id=$1",[a.id])).rows[0].n,3);
  // The editor changes nothing in Postgres: no roles, grants, relations or view edits.
  assert.deepEqual(await schema(),before);
  console.log('ok: sql editor');
} finally { await db.end(); }
