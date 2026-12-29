import { error, redirect } from '@sveltejs/kit';
import { currentAccount } from '#lib/access';
import { accountsConfig } from '#lib/accounts/config';
import { accountsReady } from '#lib/accounts/db';
import { draftTablesReady, tableDraftWritable, tableCatalog, gridProjects } from '#lib/accounts/tables';
import type { PageServerLoad } from './$types';
export const load: PageServerLoad = async () => {
  if (accountsConfig().mode !== 'on' || !(await accountsReady()) || !(await draftTablesReady())) error(404,'Table draft is not installed.');
  const account = await currentAccount();
  if (!account) redirect(307,'/login');
  const [tables,projects] = await Promise.all([tableCatalog(account.id),gridProjects(account.id)]);
  return {tables,projects,writable:tableDraftWritable()};
};
