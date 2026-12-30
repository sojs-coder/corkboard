// Row actions on the tables page against a disposable app and database (after cutover.mjs).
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
let ip = 0;
async function call(path, {cookie, body, method='POST'}={}) {
  const form = body instanceof FormData;
  const r = await fetch(new URL(path,base),{method,headers:{Origin:base.origin,'X-Forwarded-For':`10.0.0.${++ip%250}`,...(cookie?{Cookie:cookie}:{}),...(body&&!form?{'Content-Type':'application/json'}:{})},body:form?body:body&&JSON.stringify(body)});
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
  const a = await signup('owner'), b = await signup('member'), out = await signup('outsider');
  const project = (await call('/api/boards',{cookie:a.cookie,body:{name:'Fixture'}})).data.id;
  await db.query("insert into cb_board_members(board_id,account_id,role) values($1,$2,'editor')",[project,b.id]);
  const tables = async (who) => Object.fromEntries((await db.query('select slug,id from cork_tables.tables where account_id=$1',[who.id])).rows.map(r=>[r.slug,r.id]));
  const ta = await tables(a), tb = await tables(b), to = await tables(out);
  const op = (who, body) => call('/api/tables-draft',{cookie:who.cookie,body});
  const grid = (who, table, extra={}) => op(who,{query:{table,...extra}});
  const col = (g, slug) => g.data.columns.find(c=>c.slug===slug).id;
  const names = (g) => g.data.rows.map(r=>r.name).sort();
  const count = async (sql, params) => (await db.query(`select count(*)::int n from ${sql}`,params)).rows[0].n;

  // Added rows are real records.
  for (const [slug,name] of [['people','Ada Fixture'],['people','Ada F'],['items','A note'],['items','https://github.com/o/r/issues/7'],['tasks','A task']])
    assert.equal((await op(a,{op:'add',table:ta[slug],name,project})).status,200,name);
  assert.equal(await count("cb_items where board_id=$1 and data->>'kind'='contact'",[project]),2);
  assert.equal(await count('cb_tasks where board_id=$1',[project]),1);
  await db.query(`update cb_items set data=data||'{"kind":"link"}' where board_id=$1 and data->>'text' like 'https://github%'`,[project]);
  assert.deepEqual(names(await grid(a,ta.items,{pins:false})),['A note']);
  assert.equal((await grid(a,ta.items)).data.rows.length,2);
  assert.equal((await op(out,{op:'add',table:to.items,name:'No',project})).status,409);

  // A member reads and edits the project through their own columns; an outsider can't.
  const mine = await grid(b,tb.people,{project});
  assert.deepEqual(names(mine),['Ada F','Ada Fixture']);
  const ada = mine.data.rows.find(r=>r.name==='Ada Fixture');
  assert.equal(ada.own,false);
  assert.equal((await op(b,{op:'cell',row:ada.id,column:col(mine,'email'),value:'ada@example.test'})).status,200);
  const own = await grid(a,ta.people);
  assert.deepEqual(names(await grid(a,ta.people,{project,filters:[{column:col(own,'email'),op:'contains',value:'ada@'}]})),['Ada Fixture']);
  assert.equal((await grid(out,to.people,{project})).status,404);
  assert.equal((await op(out,{op:'delete',row:ada.id})).status,409);
  assert.equal((await op(out,{op:'cell',row:ada.id,column:col(mine,'email'),value:'x@example.test'})).status,409);
  assert.equal((await op(out,{op:'cell',row:ada.id,column:col(await grid(out,to.people),'email'),value:'x@example.test'})).status,409);

  // All projects lists what each account can see: own rows and shared ones, nothing private.
  assert.equal((await op(a,{op:'add',table:ta.items,name:'Private to owner'})).status,200);
  const all = await grid(b,tb.people);
  assert.deepEqual(names(all),['Ada F','Ada Fixture']);
  assert.equal(all.data.rows.find(r=>r.name==='Ada Fixture').cells[col(all,'email')],'ada@example.test');
  assert.deepEqual(names(await grid(b,tb.tasks)),['A task']);
  assert.ok(!names(await grid(b,tb.items)).includes('Private to owner'));
  assert.deepEqual(names(await grid(b,tb.people,{filters:[{column:col(all,'email'),op:'contains',value:'ada@'}]})),['Ada Fixture']);
  assert.deepEqual(names(await grid(out,to.people)),[]);
  await db.query("delete from cb_items where data->>'text'='Private to owner'");

  // A member finds link targets on a shared board, an outsider none.
  const theirs = (await grid(b,tb.items,{pins:false})).data.rows.find(r=>r.name==='A note');
  const found = async (who,row,term) => (await op(who,{linkSearch:{row,term}})).data.map(t=>t.name).sort();
  assert.deepEqual(await found(b,theirs.id,'Ada'),['Ada F','Ada Fixture']);
  assert.deepEqual(await found(out,theirs.id,'Ada'),[]);
  const target = (await op(b,{linkSearch:{row:theirs.id,term:'Ada Fixture'}})).data[0];
  assert.equal((await op(b,{op:'link',from:theirs.id,to:target.id})).status,200);
  const linked = (await grid(b,tb.items,{pins:false})).data.rows.find(r=>r.name==='A note').links;
  assert.deepEqual(linked.map(l=>l.name),['Ada Fixture']);
  assert.equal((await op(b,{op:'unlink',row:theirs.id,link:linked[0].id})).status,200);

  // A task's people and pin are editable from Tables, for members only.
  const chore = (await grid(a,ta.tasks,{project})).data.rows[0].source.id;
  const editor = (who) => op(who,{taskEditor:chore});
  assert.equal((await editor(out)).status,404);
  const open_ = (await editor(b)).data;
  assert.ok(open_.contacts.includes('Ada Fixture'));
  assert.equal((await call(`/api/tasks/${chore}`,{cookie:b.cookie,method:'PATCH',body:{people:['Ada Fixture']}})).status,200);
  const card = open_.projects.find(p=>p.id===project).cards.find(c=>c.label.startsWith('A note'));
  const [,boardId,cardId] = card.value.split(':');
  assert.equal((await call(`/api/tasks/${chore}/pin`,{cookie:b.cookie,body:{boardId,cardId}})).status,200);
  const pinned = (await editor(b)).data;
  assert.deepEqual(pinned.people,['Ada Fixture']);
  assert.ok(pinned.pinned.startsWith(`i:${project}:`));
  assert.ok(pinned.projects.find(p=>p.id===project).cards.some(c=>c.value===pinned.pinned));
  assert.equal((await call(`/api/tasks/${chore}/pin`,{cookie:b.cookie,body:{boardId:project}})).status,200);
  assert.equal((await editor(b)).data.pinned,`b:${project}`);

  // Pinning to a card made a to-do tied to it; clear both for the checks below.
  await db.query(`delete from cb_links l using cb_items i where i.board_id=l.board_id and (i.id=l.from_id or i.id=l.to_id) and l.board_id=$1 and i.data->>'kind'='todo'`,[project]);
  await db.query(`delete from cb_items where board_id=$1 and data->>'kind'='todo'`,[project]);

  // A "Linked rows" task column, as GitHub sync makes, is editable.
  const rel = `rel-${suffix}`;
  await db.query("insert into cb_columns(id,scope,account_id,name,type,position) values($1,'tasks',$2,'Linked PRs','relation',1)",[rel,a.id]);
  const target_ = (await editor(a)).data.rows.find(p=>p.id===project).items.find(i=>i.label.startsWith('A note'));
  const relations = async () => (await editor(a)).data.relations.find(r=>r.id===rel).links.map(l=>l.id);
  assert.equal((await call(`/api/tasks/${chore}`,{cookie:a.cookie,method:'PATCH',body:{fields:{[rel]:[target_.value]}}})).status,200);
  assert.deepEqual(await relations(),[target_.value]);
  assert.equal((await call(`/api/tasks/${chore}`,{cookie:a.cookie,method:'PATCH',body:{fields:{[rel]:null}}})).status,200);
  assert.deepEqual(await relations(),[]);
  await db.query('delete from cb_columns where id=$1',[rel]);

  // A task's own project opens from the task.
  const own_ = await call(`/api/tasks/${chore}/board`,{cookie:a.cookie,body:{}});
  assert.equal(own_.status,200);
  assert.equal((await grid(a,ta.items,{project:own_.data.boardId})).status,200);
  assert.ok(Array.isArray((await editor(a)).data.sessions));

  // Loading Tables never rewrites a to-do card.
  const todoId = randomUUID();
  await db.query(`insert into cb_items(board_id,id,data) values($1,$2,jsonb_build_object('kind','todo','text',E'List\\nleft alone','x',0,'y',0,'w',200,'h',100))`,[project,todoId]);
  const before = await count('cb_tasks where board_id=$1',[project]);
  assert.equal((await fetch(new URL('/tables',base),{headers:{Cookie:a.cookie}})).status,200);
  assert.equal(await count('cb_tasks where board_id=$1',[project]),before);
  await db.query('delete from cb_items where board_id=$1 and id=$2',[project,todoId]);

  // The old screens lead to Tables; a stranger's board is still not found.
  const follow = (u,o={}) => fetch(new URL(u,base),{...o,redirect:'manual'});
  // A card link lands on that card's own row; a bare board link on the table with something in it.
  const sourceOf = async (kind) => (await db.query(`select i.id as item, a.id as row from cb_items i join cork_tables.legacy_rows a on a.family='item' and a.scope=i.board_id and a.source_id=i.id
    where i.board_id=$1 and i.data->>'kind'=$2 limit 1`,[project,kind])).rows[0];
  const contact = await sourceOf('contact');
  const only = (await grid(b,tb.people,{project,row:contact.row})).data.rows;
  assert.deepEqual(only.map(r=>r.id),[contact.row]);
  for (const [from,to_] of [['/','/tables'],['/tasks','/tables?table=tasks'],['/people','/tables?table=people'],
    [`/b/${project}`,`/tables?table=tasks&project=${project}`],[`/b/${project}?item=gone`,`/tables?table=tasks&project=${project}`],
    [`/b/${project}?item=${contact.item}`,`/tables?table=people&project=${project}&row=${contact.row}`],
    [`/b/${project}?card=${contact.item}`,`/tables?table=people&project=${project}&row=${contact.row}`]]) {
    const r = await follow(from,{headers:{Cookie:b.cookie}});
    assert.equal(r.status,307,from); assert.equal(r.headers.get('location'),to_,from);
  }
  assert.equal((await follow(`/b/${project}`,{headers:{Cookie:out.cookie}})).status,404);
  assert.equal((await follow(`/b/${project}/share`,{headers:{Cookie:b.cookie}})).status,200);
  assert.equal((await follow(`/tables?project=${project}`,{headers:{Cookie:b.cookie}})).status,200);

  // A member's delete never discards the owner's table-only values.
  assert.equal((await op(a,{op:'column',table:ta.people,label:'Private'})).status,200);
  const secret = col(await grid(a,ta.people),'private');
  const adaE = (await grid(a,ta.people)).data.rows.find(r=>r.name==='Ada F');
  assert.equal((await op(a,{op:'cell',row:adaE.id,column:secret,value:'owner only'})).status,200);
  assert.equal((await op(b,{op:'delete',row:adaE.id})).status,409);
  assert.equal(await count('cork_tables.cells where row_id=$1 and column_id=$2',[adaE.id,secret]),1);
  assert.equal(await count("cb_items where board_id=$1 and data->>'kind'='contact'",[project]),2);
  assert.equal((await op(a,{op:'cell',row:adaE.id,column:secret,value:''})).status,200);

  // A merge chosen inside a project leaves same-name cards elsewhere alone.
  const other = (await call('/api/boards',{cookie:a.cookie,body:{name:'Elsewhere'}})).data.id;
  for (const name of ['Ada F','Ada Fixture','Ada Fixture'])
    assert.equal((await op(a,{op:'add',table:ta.people,name,project:other})).status,200);
  const elsewhere = async () => (await db.query("select data->>'text' as n from cb_items where board_id=$1 order by 1",[other])).rows.map(r=>r.n);
  const reach = (await call('/api/people/merge',{cookie:a.cookie,body:{names:['Ada Fixture','Ada F'],preview:true}})).data;
  assert.equal(reach.cards,5);
  assert.deepEqual(reach.projects.sort(),['Elsewhere','Fixture']);

  // A member's edit adds no choices to the owner's column.
  assert.equal((await op(a,{op:'column',table:ta.people,label:'Tags',type:'multi',options:['one']})).status,200);
  assert.equal((await op(b,{op:'column',table:tb.people,label:'Tags',type:'multi'})).status,200);
  const tagged = (await grid(a,ta.people,{project})).data.rows[0];
  await op(b,{op:'cell',row:tagged.id,column:col(await grid(b,tb.people),'tags'),value:'["sneaky"]'});
  assert.deepEqual((await grid(a,ta.people)).data.columns.find(c=>c.slug==='tags').options,['one']);

  // With no project, a new record never lands somewhere shared.
  assert.equal((await op(a,{op:'add',table:ta.items,name:'Loose note'})).status,200);
  assert.equal(await count(`cb_items i where i.data->>'text'='Loose note' and exists (select 1 from cb_board_members m where m.board_id=i.board_id and m.account_id<>$1)`,[a.id]),0);
  await db.query("delete from cb_items where data->>'text'='Loose note'");
  // Many adds at once finish: each uses only its own connection.
  const burst = await Promise.all(Array.from({length:25},(_,i)=>op(out,{op:'add',table:to.items,name:`Burst ${i}`})));
  assert.deepEqual([...new Set(burst.map(r=>r.status))],[200]);

  // A merge that can't remove a copy changes nothing at all.
  const third = (await call('/api/boards',{cookie:a.cookie,body:{name:'Third'}})).data.id;
  for (const name of ['Bo One','Bo Two']) assert.equal((await op(a,{op:'add',table:ta.people,name,project:third})).status,200);
  const bos = (await grid(a,ta.people,{project:third})).data.rows;
  for (const r of bos) assert.equal((await op(a,{op:'cell',row:r.id,column:secret,value:'kept'})).status,200);
  assert.equal((await call('/api/people/merge',{cookie:a.cookie,body:{names:['Bo One','Bo Two'],keep:'Bo One',board:third}})).status,409);
  assert.deepEqual(names(await grid(a,ta.people,{project:third})),['Bo One','Bo Two']);
  for (const r of bos) assert.equal((await op(a,{op:'cell',row:r.id,column:secret,value:''})).status,200);
  assert.equal((await call('/api/people/merge',{cookie:a.cookie,body:{names:['Bo One','Bo Two'],keep:'Bo One',board:third}})).status,200);
  assert.deepEqual(names(await grid(a,ta.people,{project:third})),['Bo One']);
  await db.query('delete from cb_items where board_id=$1',[third]);

  // Merge, link, unlink.
  assert.equal((await call('/api/people/merge',{cookie:a.cookie,body:{names:['Ada Fixture','Ada F'],keep:'Ada Fixture',board:project}})).status,200);
  assert.deepEqual(names(await grid(a,ta.people,{project})),['Ada Fixture']);
  assert.deepEqual(await elsewhere(),['Ada F','Ada Fixture','Ada Fixture']);
  await db.query('delete from cb_items where board_id=$1',[other]);
  assert.deepEqual(names(await grid(a,ta.people)),['Ada Fixture']);
  const person = (await grid(a,ta.people)).data.rows[0];
  const note = (await grid(a,ta.items,{pins:false})).data.rows[0];
  assert.equal((await op(a,{op:'link',from:note.id,to:person.id})).status,200);
  const links = async () => (await grid(a,ta.items,{pins:false})).data.rows[0].links;
  assert.equal((await links()).length,1);
  assert.equal((await op(out,{op:'unlink',row:note.id,link:(await links())[0].id})).status,409);
  assert.equal((await op(a,{op:'unlink',row:note.id,link:(await links())[0].id})).status,200);
  assert.equal((await links()).length,0);

  // Upload, then delete: the row, record and file go, and table-only values don't block it.
  const form = new FormData(); form.append('file',new Blob([new Uint8Array([1,2,3])],{type:'image/png'}),'dot.png');
  const file = (await call(`/api/files?board=${project}`,{cookie:a.cookie,body:form})).data;
  assert.equal((await call(`/api/items?board=${project}`,{cookie:a.cookie,body:{id:randomUUID(),kind:'photo',x:0,y:0,w:100,h:100,text:'dot.png',fileId:file.id,fileName:'dot.png',mime:'image/png'}})).status,201);
  const photo = (await grid(a,ta.items)).data.rows.find(r=>r.name==='dot.png');
  assert.equal(photo.source.fileId,file.id);
  assert.equal((await op(a,{op:'column',table:ta.items,label:'Mine'})).status,200);
  const custom = col(await grid(a,ta.items),'mine');
  assert.equal((await op(a,{op:'cell',row:photo.id,column:custom,value:'table only'})).status,200);
  assert.equal((await op(a,{op:'delete',row:photo.id})).status,200);
  assert.equal(await count('cb_files where board_id=$1',[project]),0);
  const task = (await grid(a,ta.tasks)).data.rows[0];
  assert.equal(task.source.family,'task');
  assert.equal((await op(b,{op:'delete',row:task.id})).status,200);
  assert.equal(await count('cb_tasks where board_id=$1',[project]),0);
  assert.equal((await op(a,{op:'delete',row:person.id})).status,200);
  assert.equal(await count("cb_items where board_id=$1 and data->>'kind'='contact'",[project]),0);
  assert.deepEqual(names(await grid(a,ta.people)),[]);
  console.log('ok: row actions');
} finally { await db.end(); }
