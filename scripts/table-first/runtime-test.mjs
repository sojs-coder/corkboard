import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { Client } from '@modelcontextprotocol/client';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/client';

// Start the draft app and install the schema in the same throwaway database.
const local = (url) => ['localhost','127.0.0.1','[::1]'].includes(url.hostname);
const base = new URL(process.env.CORK_TABLES_APP ?? 'http://127.0.0.1:5181');
const connectionString = process.env.DATABASE_URL;
if (process.env.CORK_TABLES_DISPOSABLE !== 'yes' || !connectionString || !(local(base) && local(new URL(connectionString)))) {
  throw Error('Use a disposable local app and database');
}
const db = new pg.Client({connectionString});
const suffix = randomUUID();
const project = `fixture-${suffix}`;
const clients = [];
const post = (path, body, cookie) => fetch(new URL(path,base),{
  method:'POST', headers:{Origin:base.origin,'Content-Type':'application/json',...(cookie ? {Cookie:cookie} : {})},body:JSON.stringify(body),
});
const rest = (body, cookie) => post('/api/tables-draft',body,cookie);
async function signup(name) {
  const email=`${name}-${suffix}@example.test`;
  const r=await post('/api/signup',{email,password:`fixture-only-${suffix}`});
  assert.equal(r.status,201);
  const account=(await db.query('select id from cb_accounts where email_norm=$1',[email])).rows[0];
  const cookie=r.headers.getSetCookie().find(c=>c.startsWith('cb_acct='))?.split(';')[0];
  assert.ok(cookie);
  return {...account,cookie};
}
async function mcp(account) {
  const response=await post('/api/account/tokens',{name:'Local table test'},account.cookie);
  assert.equal(response.status,201);
  const {token}=await response.json();
  const client=new Client({name:'table-draft-fixture',version:'1.0.0'},{versionNegotiation:{mode:'legacy'}});
  clients.push(client);
  await client.connect(new StreamableHTTPClientTransport(new URL('/api/mcp',base),{requestInit:{headers:{Authorization:`Bearer ${token}`}}}));
  return (name,args={})=>client.callTool({name,arguments:args});
}

await db.connect();
try {
  const a=await signup('owner'), b=await signup('member');
  await db.query('insert into cb_boards(id,name,created_by) values($1,$2,$3)',[project,'Fixture project',a.id]);
  await db.query("insert into cb_board_members(board_id,account_id,role) values($1,$2,'owner'),($1,$3,'editor')",[project,a.id,b.id]);
  const owner=await mcp(a), member=await mcp(b);
  const created=await owner('edit_data_table',{change:{op:'quick_note',name:'Shared fixture',note:'A member can read this note.',project}});
  assert.equal(created.isError,undefined);
  const table=created.structuredContent.table;
  const privateNote=await rest({op:'quick_note',name:'Private fixture',note:'Only the owner can read this note.'},a.cookie);
  assert.equal(privateNote.status,200);
  const projectRows=await member('read_project_rows',{project});
  assert.deepEqual(projectRows.structuredContent.rows.map(r=>r.name),['Shared fixture']);
  assert.deepEqual(projectRows.structuredContent.rows[0].fields,[{label:'Note',value:'A member can read this note.'}]);
  assert.deepEqual((await member('list_data_tables')).structuredContent.tables,[]);
  assert.equal((await owner('query_data_table',{table})).structuredContent.rows.length,2);
  await db.query('delete from cb_board_members where board_id=$1 and account_id=$2',[project,b.id]);
  assert.equal((await rest({projectView:{project}},b.cookie)).status,404);
  assert.equal((await member('read_project_rows',{project})).isError,true);
  console.log('Draft app and MCP agree on private tables, shared Quick notes, and current membership.');
} finally {
  await Promise.all(clients.map(client=>client.close()));
  await db.end();
}
