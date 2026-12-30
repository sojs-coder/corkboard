import { createHash, createHmac } from 'node:crypto';
import { Client } from 'pg';
import { accountsConfig } from './config';
import { pool } from './db';
import { ensureFeedTables } from './feeds/schema';

/**
 * The read-only SQL editor. A query runs on its own connection, logged in as a
 * database role that belongs to one account and may only read the cork_read
 * views. Those views filter by session_user, so nothing typed can widen what is
 * visible. The app's own connection never runs typed SQL.
 */
const MAX_ROWS = 500;
const MAX_CELL = 5000;
/** Tables that also list rows members shared through a project, as the Tables page does. */
const SHARED = ['people', 'items', 'tasks', 'quick_notes'];

export class SqlError extends Error {}

const roleFor = (account: string) => `cork_sql_${createHash('md5').update(account).digest('hex')}`;
function passwordFor(role: string) {
  const key = process.env.SECRETS_KEY;
  if (!key || key.length < 32) throw new SqlError('SQL needs SECRETS_KEY to be set on the server.');
  return createHmac('sha256', key).update(`cork-sql:${role}`).digest('base64url');
}

/** Makes (or repairs) the account's read-only role. Safe to run again. */
async function provision(account: string) {
  await ensureFeedTables();
  const role = roleFor(account), db = await pool().connect();
  try {
    await db.query('begin');
    await db.query("select pg_advisory_xact_lock(hashtext('cork-sql'))");
    if (!(await db.query('select 1 from pg_roles where rolname=$1', [role])).rowCount) await db.query(`create role ${role}`);
    await db.query(`alter role ${role} login nosuperuser nocreatedb nocreaterole noinherit noreplication nobypassrls connection limit 3 password ${db.escapeLiteral(passwordFor(role))}`);
    // Feed values show on your own rows only, never on rows someone shared.
    await db.query(`create or replace view cork_read.cells with (security_barrier = true) as
      select c.row_id, c.column_id, col.label, col.slug, c.value
        from cork_tables.all_cells c join cork_read.rows r on r.id = c.row_id
        join cork_tables.all_columns col on col.id = c.column_id
        join cork_tables.rows base on base.id=c.row_id
        where not col.owner_only or exists (select 1 from cork_tables.readers rr where rr.role_name=session_user and rr.account_id=base.account_id)
      union all
      select f.row_id, f.column_id, col.label, col.slug, f.value
        from public.cb_feed_values f join cork_read.rows r on r.id = f.row_id
        join cork_tables.columns col on col.id = f.column_id
        join cork_tables.rows base on base.id=f.row_id
        join cork_tables.readers rr on rr.role_name=session_user and rr.account_id=base.account_id`);
    await db.query(`insert into cork_tables.readers(role_name,account_id) values($1,$2)
      on conflict (account_id) do update set role_name=excluded.role_name`, [role, account]);
    await db.query(`grant usage on schema cork_read to ${role}`);
    await db.query(`grant select on all tables in schema cork_read to ${role}`);
    await db.query('commit');
  } catch (e) {
    await db.query('rollback');
    throw e;
  } finally {
    db.release();
  }
}

async function connect(account: string) {
  const cfg = accountsConfig();
  if (cfg.mode !== 'on') throw new SqlError('SQL is not available here.');
  const role = roleFor(account), url = new URL(cfg.databaseUrl);
  url.username = role;
  url.password = passwordFor(role);
  const ssl = process.env.PGSSL === 'true' ? { rejectUnauthorized: false } : undefined;
  const client = new Client({ connectionString: url.href, ssl, connectionTimeoutMillis: 5000 });
  client.on('error', () => {});
  await client.connect();
  return client;
}

const clean = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 48) || 'column';

type Table = { name: string; columns: string[]; create: string };

/** One view per table, with a column per field, so typed SQL reads like the Tables page. */
async function tableViews(account: string, client: Client): Promise<Table[]> {
  const db = pool();
  const tables = (await db.query<{ id: string; slug: string }>('select id,slug from cork_tables.tables where account_id=$1 order by slug limit 100', [account])).rows;
  const columns = (await db.query<{ table_id: string; label: string; slug: string }>(
    `select c.table_id,c.label,c.slug from cork_tables.all_columns c join cork_tables.tables t on t.id=c.table_id
     where t.account_id=$1 order by c.position,c.id`, [account])).rows;
  const peers = (await db.query<{ id: string; slug: string }>('select id,slug from cork_tables.tables where slug = any($1)', [SHARED])).rows;
  return tables.map((t) => {
    const ids = SHARED.includes(t.slug) ? peers.filter((p) => p.slug === t.slug).map((p) => p.id) : [t.id];
    const used = new Set(['id', 'name', 'projects', 'created_at', 'updated_at']);
    const fields = columns.filter((c) => c.table_id === t.id).map((c) => {
      // Imported custom columns have machine slugs; name them after their label.
      const base = c.slug.startsWith('legacy_') ? clean(c.label) : c.slug;
      let as = base;
      for (let n = 2; used.has(as); n++) as = `${base}_${n}`;
      used.add(as);
      return { as, slug: c.slug };
    });
    const list = `(${ids.map((i) => client.escapeLiteral(i)).join(',')})`;
    return {
      name: t.slug,
      columns: ['name', ...fields.map((f) => f.as), 'projects', 'created_at', 'updated_at', 'id'],
      create: `create temp view ${client.escapeIdentifier(t.slug)} as
        select r.name, ${fields.map((f) => `c.v->>${client.escapeLiteral(f.slug)} as ${client.escapeIdentifier(f.as)}, `).join('')}p.projects, r.created_at, r.updated_at, r.id
        from cork_read.rows r
        left join (select row_id, jsonb_object_agg(slug, value) as v from cork_read.cells group by row_id) c on c.row_id=r.id
        left join (select pr.row_id, string_agg(j.name, ', ' order by j.name) as projects from cork_read.project_rows pr
          join cork_read.projects j on j.id=pr.project_id group by pr.row_id) p on p.row_id=r.id
        where r.table_id in ${list}`,
    };
  });
}

export type SqlResult = { columns: string[]; rows: (string | null)[][]; truncated: boolean; ms: number; tables: { name: string; columns: string[] }[] };

const running = new Set<string>();

/** Runs one SELECT as the account's read-only role. An empty string only lists the tables. */
export async function runSql(account: string, input: string): Promise<SqlResult> {
  const sql = input.trim().replace(/;+\s*$/, '');
  if (running.has(account)) throw new SqlError('Your last query is still running.');
  running.add(account);
  let client: Client | undefined;
  try {
    // Provisioning is repeated each time so a restored or changed database heals itself.
    await provision(account);
    client = await connect(account);
    await client.query("set statement_timeout = '8s'");
    const tables = await tableViews(account, client);
    for (const t of tables) await client.query(t.create);
    const listed = tables.map(({ name, columns }) => ({ name, columns }));
    if (!sql) return { columns: [], rows: [], truncated: false, ms: 0, tables: listed };
    const started = Date.now();
    await client.query('begin transaction read only');
    try {
      // A cursor takes only a query, and the extended protocol only one statement.
      await client.query({ text: `declare cork_q no scroll cursor for\n${sql}`, queryMode: 'extended' } as never);
      const out = await client.query({
        text: `fetch ${MAX_ROWS + 1} from cork_q`, rowMode: 'array', types: { getTypeParser: () => (v: string) => v },
      } as never) as unknown as { fields: { name: string }[]; rows: (string | null)[][] };
      return {
        columns: out.fields.map((f) => f.name),
        rows: out.rows.slice(0, MAX_ROWS).map((r) => r.map((v) => (v && v.length > MAX_CELL ? `${v.slice(0, MAX_CELL)}…` : v))),
        truncated: out.rows.length > MAX_ROWS,
        ms: Date.now() - started,
        tables: listed,
      };
    } catch (e) {
      const err = e as { code?: string; message: string };
      if (err.code === '57014') throw new SqlError('That query ran too long and was stopped.');
      // Database messages about your own query are what make it fixable.
      if (err.code) throw new SqlError(err.message);
      throw e;
    }
  } finally {
    await client?.end().catch(() => {});
    running.delete(account);
  }
}
