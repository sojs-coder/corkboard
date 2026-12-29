import assert from 'node:assert/strict';
import fs from 'node:fs';
import pg from 'pg';
import { ensureSchema } from '../../src/lib/accounts/core.mjs';

// Run only against a newly initialized disposable Postgres instance.
if (process.env.CORK_TABLES_DISPOSABLE !== 'yes') throw Error('Disposable database required');
const socket = process.env.CORK_TABLES_SOCKET;
if (!socket || !socket.startsWith('/')) throw Error('Use a local socket directory');
const connect = async (user) => {
  const client = new pg.Client({ host: socket, user, database: 'postgres', port: 55441 });
  await client.connect();
  return client;
};
const admin = await connect('postgres');
const clients = [admin];
try {
  await ensureSchema(admin);
  for (const name of ['schema.sql', 'provision-example.sql']) await admin.query(fs.readFileSync(new URL(name, import.meta.url), 'utf8'));
  const a = await connect('cork_fixture_a'); clients.push(a);
  const b = await connect('cork_fixture_b'); clients.push(b);
  await admin.query(`
    insert into cork_tables.tables(id,account_id,label,slug) values
      ('10000000-0000-0000-0000-000000000000','a','People','people'),
      ('20000000-0000-0000-0000-000000000000','b','People','people');
    insert into cork_tables.rows(id,table_id,account_id,name) values
      ('a1000000-0000-0000-0000-000000000000','10000000-0000-0000-0000-000000000000','a','Private A'),
      ('a2000000-0000-0000-0000-000000000000','10000000-0000-0000-0000-000000000000','a','Shared A'),
      ('b1000000-0000-0000-0000-000000000000','20000000-0000-0000-0000-000000000000','b','Private B');
    insert into cb_accounts(id,email,email_norm,password_hash) values ('a','a@example.test','a@example.test','fixture'),('b','b@example.test','b@example.test','fixture');
    insert into cb_boards(id,name,created_by) values ('example','Example','a');
    insert into cb_board_members(board_id,account_id,role) values ('example','a','owner'),('example','b','editor');
    insert into cork_tables.project_rows values ('example','a2000000-0000-0000-0000-000000000000');
    insert into cork_tables.links(from_row,to_row,color) values ('a1000000-0000-0000-0000-000000000000','a2000000-0000-0000-0000-000000000000','red');`);
  const names = async (c) => (await c.query('select name from cork_read.rows order by name')).rows.map(r => r.name);
  assert.deepEqual(await names(a), ['Private A','Shared A']);
  assert.deepEqual(await names(b), ['Private B','Shared A']);
  assert.equal((await a.query('select * from cork_read.links')).rowCount, 1);
  assert.equal((await b.query('select * from cork_read.links')).rowCount, 0);
  await assert.rejects(b.query('select name from cork_tables.rows'), {code:'42501'});
  assert.equal((await b.query('show transaction_read_only')).rows[0].transaction_read_only, 'on');
  assert.equal((await b.query('show statement_timeout')).rows[0].statement_timeout, '2s');
  await admin.query("delete from cb_board_members where board_id='example' and account_id='b'");
  assert.deepEqual(await names(b), ['Private B']);
  assert.equal((await b.query('select * from cork_read.project_rows')).rowCount, 0);
  console.log('Account and project visibility, private links, SELECT grants and revocation passed');
} finally {
  await Promise.all(clients.map(c=>c.end()));
}
