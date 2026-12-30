import type { RequestHandler } from './$types';
import { isNativeDataConflict, nativeDataConflictResponse } from '#lib/accounts/table-conflict';
import { accountAccess } from '#lib/access';
import { taskEditor } from '#lib/accounts/taskEditor';
import { draftTablesReady, tableDraftWritable, readOriginal, listOriginals, originalQuery, originalsQuery, readGrid, queryGrid, writeGrid, mutateGrid, projectQuery, readProjectGrid, linkSearch, findLinkTargets } from '#lib/accounts/tables';
const reply = (data: unknown, status = 200) => Response.json(data, {status, headers:{'Cache-Control':'no-store'}});
export const POST: RequestHandler = async ({request}) => {
  const allowed = await accountAccess(request,'write');
  if ('denied' in allowed) return allowed.denied;
  if (!(await draftTablesReady())) return reply({error:'The table draft is not installed.'},404);
  const body = await request.json().catch(()=>null);
  if (body?.original) {
    const spec=originalQuery.safeParse(body.original);
    if (!spec.success) return reply({error:'Choose an imported row.'},400);
    const detail=await readOriginal(allowed.account.id,spec.data.row);
    return detail ? reply(detail) : reply({error:'That original row is not available.'},404);
  }
  if (typeof body?.taskEditor === 'string') {
    const editor = await taskEditor(allowed.account.id,body.taskEditor.slice(0,80));
    return editor ? reply(editor) : reply({error:'That task is not available.'},404);
  }
  if (body?.originals) {
    const spec=originalsQuery.safeParse(body.originals);
    return spec.success ? reply(await listOriginals(allowed.account.id,spec.data)) : reply({error:'Choose an original field type.'},400);
  }
  if (body?.projectView) {
    const spec = projectQuery.safeParse(body.projectView);
    if (!spec.success) return reply({error:'Choose a project.'},400);
    const project = await readProjectGrid(allowed.account.id,spec.data.project,spec.data.offset);
    return project ? reply(project) : reply({error:'That project is not available.'},404);
  }
  if (body?.linkSearch) {
    const spec = linkSearch.safeParse(body.linkSearch);
    if (!spec.success) return reply({error:'Enter at least two letters to find a row.'},400);
    return reply(await findLinkTargets(allowed.account.id,spec.data.row,spec.data.term));
  }
  const query = queryGrid.safeParse(body?.query);
  if (query.success) {
    const grid = await readGrid(allowed.account.id,query.data);
    return grid ? reply(grid) : reply({error:'That table or filter is not available.'},404);
  }
  if (!tableDraftWritable()) return reply({error:'This table preview is read-only.'},403);
  const mutation = mutateGrid.safeParse(body);
  if (!mutation.success) return reply({error:'Check the name and field values.'},400);
  let changed;
  try { changed = await writeGrid(allowed.account.id,mutation.data); }
  catch (e) { if (isNativeDataConflict(e)) return nativeDataConflictResponse(); throw e; }
  return changed ? reply(changed) : reply({error:mutation.data.op === 'cell' ? 'That value does not fit this column, or the row is not available.' : 'That name is already in use, or the row or table is not available.'},409);
};
