import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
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
  // Backfill real Postgres fixture data. Two different strings with the same
  // endpoints, a private loose task, and permissions for an existing download.
  const outsider=await signup('outsider');
  const file=`file-${suffix}`;
  const bytes=Buffer.from('fixture attachment data');
  await db.query('insert into cb_files(board_id,id,name,mime,size,data) values($1,$2,$3,$4,$5,$6)',[project,file,'evidence.txt','text/plain',bytes.length,bytes]);
  await db.query('insert into cb_items(board_id,id,data) values($1,$2,$3),($1,$4,$5)',[project,'doc-fixture',{kind:'file',text:'Published fixture',fileId:file,fileName:'evidence.txt',other:{enabled:false}},'note-fixture',{kind:'note',text:'Destination'}]);
  await db.query(`insert into cb_links(board_id,id,from_id,to_id,color) values ($1,'fixture-link-a','doc-fixture','note-fixture','red'),($1,'fixture-link-b','doc-fixture','note-fixture','green')`,[project]);
  await db.query(`insert into cb_tasks(id,account_id,title,notes,attachments)
    values ('fixture-task', $1,'Private imported task','Private fixture notes',$2)`,[a.id,JSON.stringify([{name:'Existing file',fileId:file,boardId:project}])]);
  await db.query(`insert into cb_people_fields(account_id,person_key,fields) values ($1,'fixture-person','{"secret":false}'),($2,'fixture-person','{"mine":42}')`,[a.id,b.id]);
  // There are already two native rows from the feature fixture, so this test
  // runs the unchanged import and separately exercises the runtime ACL.
  await db.query(readFileSync(new URL('backfill.sql',import.meta.url),'utf8'));
  const doc=(await db.query("select id from cork_tables.legacy_rows where family='item' and source_id='doc-fixture'")).rows[0].id;
  const task=(await db.query("select id from cork_tables.legacy_rows where family='task' and source_id='fixture-task'")).rows[0].id;
  const importedProject=await (await rest({projectView:{project}},b.cookie)).json();
  assert.equal(importedProject.rows.find(r=>r.id===doc).links.length,2);
  assert.equal(importedProject.rows.some(r=>r.id===task),false);
  const detail=await (await rest({original:{row:doc}},b.cookie)).json();
  assert.deepEqual(detail.payload.other,{enabled:false});
  assert.equal(detail.files.length,1);
  const originalHref=detail.files[0].href;
  assert.equal((await rest({original:{row:doc}},outsider.cookie)).status,404);
  assert.equal((await rest({original:{row:task}},b.cookie)).status,404);
  assert.equal((await rest({original:{row:task}},a.cookie)).status,200);
  assert.equal((await rest({op:'rename',row:doc,name:'Must stay unchanged'},a.cookie)).status,409);
  const privateValues=await (await rest({originals:{kind:'person_fields'}},b.cookie)).json();
  assert.deepEqual(privateValues.entries.map(e=>e.payload),[{mine:42}]);
  const mcpOriginal=await member('read_imported_row',{row:doc});
  assert.equal(mcpOriginal.structuredContent.files[0].href,originalHref);
  const download=(cookie)=>fetch(new URL(originalHref,base),{headers:{Cookie:cookie}});
  const allowed=await download(b.cookie);
  assert.equal(allowed.status,200);
  assert.equal(allowed.headers.get('cache-control'),'no-store');
  assert.match(allowed.headers.get('content-disposition'),/^attachment;/);
  assert.deepEqual(Buffer.from(await allowed.arrayBuffer()),bytes);
  assert.equal((await download(outsider.cookie)).status,404);
  await db.query('delete from cb_board_members where board_id=$1 and account_id=$2',[project,b.id]);
  assert.equal((await rest({projectView:{project}},b.cookie)).status,404);
  assert.equal((await member('read_project_rows',{project})).isError,true);
  assert.equal((await rest({original:{row:doc}},b.cookie)).status,404);
  assert.equal((await download(b.cookie)).status,404);
  assert.equal((await member('read_imported_row',{row:doc})).isError,true);
  console.log('Draft app and MCP agree on private tables, shared Quick notes, and current membership.');
} finally {
  await Promise.all(clients.map(client=>client.close()));
  await db.end();
}
