import { error, redirect } from '@sveltejs/kit';
import { currentAccount } from '#lib/access';
import { accountsConfig } from '#lib/accounts/config';
import { accountsReady } from '#lib/accounts/db';
import { draftTablesReady, tableDraftWritable, tableCatalog } from '#lib/accounts/tables';
import { defaultBoard, listBoards } from '#lib/accounts/boards';
import type { PageServerLoad } from './$types';
export const load: PageServerLoad = async () => {
  if (accountsConfig().mode !== 'on' || !(await accountsReady()) || !(await draftTablesReady())) error(404,'Tables are not installed.');
  const account = await currentAccount();
  if (!account) redirect(307,'/login');
  const [tables,boards,defaultProject] = await Promise.all([tableCatalog(account.id),listBoards(account.id),defaultBoard(account.id)]);
  const projects = boards.map(b=>({id:b.id,name:b.name,github:b.github.length>0}));
  return {tables,projects,defaultProject,writable:tableDraftWritable()};
};
