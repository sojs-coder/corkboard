import { spawn } from 'node:child_process';
import { pool } from './db';
import { ensureFeedTables } from './feeds/schema';
import { readGrid, tableColumns } from './tables';

/**
 * The read-only SQL editor. Typed SQL never reaches Postgres. The rows the Tables
 * page would show this account are read with that page's own query, copied into a
 * throwaway in-memory SQLite database in a separate process, and the SQL runs
 * there. The process has no environment, no connection and no files open, so what
 * it was handed is all there is to see or change.
 */
const MAX_ROWS = 500;
const MAX_CELL = 5000;
/** Characters of result kept, checked row by row inside the query process. */
const MAX_RESULT = 2_000_000;
/** Kernel limit on the query process's memory, in KB. A value that would pass it fails. */
const MEMORY_KB = 400_000;
const QUERY_MS = 8_000;
const TOTAL_MS = 25_000;
/** Rows and characters copied out of Postgres for one query, across all the tables it names. */
const MAX_SOURCE_ROWS = 20_000;
const MAX_SOURCE_CHARS = 10_000_000;

export class SqlError extends Error {}

// Runs in the child. Plain text so the server build has no extra file to ship.
const CHILD = `
const { DatabaseSync } = require('node:sqlite');
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => (input += d));
process.stdin.on('end', () => {
  const reply = (x) => process.stdout.write(JSON.stringify(x));
  try {
    const { tables, sql, maxRows, maxCell, maxResult } = JSON.parse(input);
    const id = (s) => '"' + s.replace(/"/g, '""') + '"';
    const db = new DatabaseSync(':memory:');
    db.exec('pragma temp_store=memory'); // sorts stay under the memory limit, never on disk
    db.exec('begin');
    for (const t of tables) {
      db.exec('create table ' + id(t.name) + ' (' + t.columns.map((c) => id(c.name) + (c.numeric ? ' numeric' : ' text')).join(',') + ')');
      const add = db.prepare('insert into ' + id(t.name) + ' values (' + t.columns.map(() => '?').join(',') + ')');
      for (const row of t.rows) add.run(...row);
    }
    db.exec('commit');
    db.exec('pragma query_only=on');
    const query = db.prepare(sql);
    const columns = query.columns().map((c) => c.name);
    query.setReturnArrays(true);
    const rows = [];
    let size = 0, truncated = false;
    for (const row of query.iterate()) {
      if (rows.length >= maxRows) { truncated = true; break; }
      const cells = row.map((v) => {
        if (v === null) return null;
        const s = v instanceof Uint8Array ? '[' + v.length + ' bytes]' : String(v);
        const out = s.length > maxCell ? s.slice(0, maxCell) + '\\u2026' : s;
        size += out.length;
        return out;
      });
      if (size > maxResult) { truncated = true; break; }
      rows.push(cells);
    }
    reply({ columns, rows, truncated });
  } catch (e) {
    reply({ error: String(e && e.message || e) });
  }
});
`;

type Source = { name: string; columns: { name: string; numeric: boolean }[]; rows: (string | null)[][] };
type Output = { columns: string[]; rows: (string | null)[][]; truncated: boolean };

function query(tables: Source[], sql: string, ms: number): Promise<Output> {
  return new Promise((resolve, reject) => {
    // No memory limit, no run: the shell only starts the process once the limit is set.
    const child = spawn('/bin/sh', ['-c', `ulimit -d ${MEMORY_KB} && exec "$0" "$@"`, process.execPath, '--no-warnings', '--max-old-space-size=256', '-e', CHILD],
      { env: {}, stdio: ['pipe', 'pipe', 'ignore'] });
    let out = '', timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, ms);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d: string) => { out += d; if (out.length > MAX_RESULT * 8) child.kill('SIGKILL'); });
    child.stdin.on('error', () => {});
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', () => {
      clearTimeout(timer);
      if (timedOut) return reject(new SqlError('That query ran too long and was stopped.'));
      try {
        const result = JSON.parse(out) as Output & { error?: string };
        if (result.error) reject(new SqlError(result.error));
        else resolve(result);
      } catch {
        reject(new SqlError('That query needed too much memory and was stopped.'));
      }
    });
    child.stdin.end(JSON.stringify({ tables, sql, maxRows: MAX_ROWS, maxCell: MAX_CELL, maxResult: MAX_RESULT }));
  });
}

const clean = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 48) || 'column';

type Table = { id: string; name: string; columns: { name: string; numeric: boolean; column?: string }[] };

async function catalog(account: string, check: () => void): Promise<Table[]> {
  await ensureFeedTables();
  const db = pool();
  const tables = (await db.query<{ id: string; slug: string }>('select id,slug from cork_tables.tables where account_id=$1 order by slug limit 100', [account])).rows;
  const found: Table[] = [];
  // One at a time, so listing never takes more than one pooled connection.
  for (const t of tables) {
    check();
    const used = new Set(['name', 'projects', 'linked_to', 'id']);
    const fields = (await tableColumns(db, account, t.id)).map((c) => {
      // Imported custom columns have machine slugs; name them after their label.
      const base = c.slug.startsWith('legacy_') ? clean(c.label) : c.slug;
      let name = base;
      for (let n = 2; used.has(name); n++) name = `${base}_${n}`;
      used.add(name);
      return { name, numeric: c.type === 'number', column: c.id };
    });
    const plain = (name: string) => ({ name, numeric: false });
    found.push({ id: t.id, name: t.slug, columns: [plain('name'), ...fields, plain('projects'), plain('linked_to'), plain('id')] });
  }
  return found;
}

const blank = (v: string | undefined) => (!v || v === '[]' ? null : v);

/** Exactly what the Tables page lists for this table with no project or filter chosen. */
async function load(account: string, table: Table, limit: number): Promise<Source> {
  const grid = await readGrid(account, { table: table.id, offset: 0, filters: [], sortBy: 'name', descending: false, pins: true }, limit);
  if (!grid) throw new SqlError('That table is not available.');
  if (grid.truncated) throw new SqlError('Those tables hold too much to query at once.');
  const fields = table.columns.slice(1, -3);
  return {
    name: table.name,
    columns: table.columns,
    rows: grid.rows.map((r) => [r.name, ...fields.map((f) => blank(r.cells[f.column!])),
      r.projects.map((p) => p.name).sort().join(', ') || null, r.links.map((l) => l.name).join(', ') || null, r.id]),
  };
}

export type SqlResult = Output & { ms: number; tables: { name: string; columns: string[] }[] };

const running = new Set<string>();
/** Queries at once across everyone, which bounds the memory they can take together. */
const MAX_RUNNING = 2;

/** Runs one SELECT over the account's own view of its tables. An empty string only lists them. */
export async function runSql(account: string, input: string): Promise<SqlResult> {
  const sql = input.trim();
  const statement = sql.replace(/^(\s|--[^\n]*(\n|$)|\/\*[\s\S]*?\*\/)+/, '');
  // Queries only. ATTACH and friends would reach the server's disk, so nothing else is let through.
  if (sql && !/^(select|with|values)\b/i.test(statement)) throw new SqlError('Only SELECT queries run here.');
  if (running.has(account)) throw new SqlError('Your last query is still running.');
  if (running.size >= MAX_RUNNING) throw new SqlError('The editor is busy. Try again in a moment.');
  running.add(account);
  const started = Date.now();
  const left = () => TOTAL_MS - (Date.now() - started);
  const check = () => { if (left() <= 0) throw new SqlError('Reading your tables took too long.'); };
  const work = async (): Promise<SqlResult> => {
    const tables = await catalog(account, check);
    const listed = tables.map((t) => ({ name: t.name, columns: t.columns.map((c) => c.name) }));
    if (!sql) return { columns: [], rows: [], truncated: false, ms: 0, tables: listed };
    const sources: Source[] = [];
    let rows = 0, chars = 0;
    // Only the tables the query names are read.
    for (const t of tables.filter((t) => new RegExp(`(?<![a-z0-9_])${t.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![a-z0-9_])`, 'i').test(sql))) {
      check();
      const source = await load(account, t, MAX_SOURCE_ROWS - rows);
      rows += source.rows.length;
      for (const row of source.rows) for (const v of row) chars += v?.length ?? 0;
      if (chars > MAX_SOURCE_CHARS) throw new SqlError('Those tables hold too much to query at once.');
      sources.push(source);
    }
    check();
    return { ...(await query(sources, sql, Math.min(QUERY_MS, left()))), ms: Date.now() - started, tables: listed };
  };
  // The slot is freed when the work really ends, even after the caller has been told to stop waiting.
  const done = work().finally(() => running.delete(account));
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([done, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new SqlError('That took too long and was stopped.')), TOTAL_MS);
    })]);
  } finally {
    clearTimeout(timer);
  }
}
