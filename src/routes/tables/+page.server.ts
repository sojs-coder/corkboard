import { error, redirect } from '@sveltejs/kit';
import { currentAccount } from '#lib/access';
import { accountsConfig } from '#lib/accounts/config';
import { accountsReady } from '#lib/accounts/db';
import { draftTablesReady, tableDraftWritable, tableCatalog, privateProject } from '#lib/accounts/tables';
import { listBoards } from '#lib/accounts/boards';
import { liftAllTodos } from '#lib/accounts/todos';
import type { PageServerLoad } from './$types';
export const load: PageServerLoad = async () => {
  if (accountsConfig().mode !== 'on' || !(await accountsReady()) || !(await draftTablesReady())) error(404,'Tables are not installed.');
  const account = await currentAccount();
  if (!account) redirect(307,'/login');
  // Every to-do card's lines become tasks first, as the Tasks page did.
  await liftAllTodos(account.id);
  const [tables,boards,ownProject] = await Promise.all([tableCatalog(account.id),listBoards(account.id),privateProject(account.id)]);
  const projects = boards.map(b=>({id:b.id,name:b.name,github:b.github.length>0,others:b.members-1}));
  return {tables,projects,ownProject:ownProject ?? null,writable:tableDraftWritable()};
};
