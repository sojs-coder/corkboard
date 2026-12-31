import type { RequestHandler } from './$types';
import { accountAccess } from '#lib/access';
import { draftTablesReady } from '#lib/accounts/tables';
import { runSql, SqlError } from '#lib/accounts/sqlEditor';

const reply = (data: unknown, status = 200) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });

/** Signed-in browser sessions only; agent keys never reach this. */
export const POST: RequestHandler = async ({ request }) => {
  // 'write' for its same-origin check: the query itself cannot change anything.
  const allowed = await accountAccess(request, 'write');
  if ('denied' in allowed) return allowed.denied;
  if (!(await draftTablesReady())) return reply({ error: 'Tables are not installed.' }, 404);
  const body = (await request.json().catch(() => null)) as { sql?: unknown } | null;
  if (typeof body?.sql !== 'string' || body.sql.length > 20_000) return reply({ error: 'Type a query.' }, 400);
  try {
    return reply(await runSql(allowed.account.id, body.sql));
  } catch (e) {
    if (e instanceof SqlError) return reply({ error: e.message }, 400);
    console.error('sql editor:', (e as { code?: string }).code ?? (e as Error).name);
    return reply({ error: 'SQL is not available right now.' }, 503);
  }
};
