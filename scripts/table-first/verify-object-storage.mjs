// Run inside the app's own environment, never by copying credentials out.
// This checks only metadata and uses the same private keys as BoardDbStore.
import { AwsClient } from 'aws4fetch';
import pg from 'pg';
import { pathToFileURL } from 'node:url';

export async function verifyObjectLengths(rows, head) {
  let checked=0, missing=0, badLength=0, errors=0;
  for (const row of rows) {
    try {
      const response=await head(`${row.board_id}/${row.id}`);
      if (response.status===404) missing++;
      else if (!response.ok) errors++;
      else if (response.headers.get('content-length')!==String(row.size)) badLength++;
      checked++;
    } catch { errors++; checked++; }
  }
  return {checked,missing,badLength,errors};
}

async function main() {
  if (process.env.CORKBOARD_VERIFY_OBJECT_STORAGE!=='yes' || !process.env.DATABASE_URL) throw Error('Explicit storage verification environment required');
  const db=new pg.Client({connectionString:process.env.DATABASE_URL, statement_timeout:6000, connectionTimeoutMillis:4000});
  await db.connect();
  let rows, dbCount;
  try {
    await db.query('begin isolation level repeatable read read only');
    ({rows}=await db.query('select board_id,id,size from public.cb_files where data is null order by board_id,id limit 513'));
    dbCount=(await db.query('select count(*) from public.cb_files where data is not null')).rows[0].count;
    await db.query('rollback');
  } finally { await db.end(); }
  if (rows.length>512) throw Error('Storage verification limit exceeded');
  if (!rows.length) { console.log(`OBJECTS|${dbCount}|0|0|0|0`); return; }
  const { S3_BUCKET, S3_ENDPOINT, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY, S3_REGION }=process.env;
  if (!S3_BUCKET || !S3_ENDPOINT || !S3_ACCESS_KEY_ID || !S3_SECRET_ACCESS_KEY) throw Error('Storage not configured');
  const aws=new AwsClient({accessKeyId:S3_ACCESS_KEY_ID,secretAccessKey:S3_SECRET_ACCESS_KEY,service:'s3',region:S3_REGION || 'auto',retries:0});
  const endpoint=new URL(S3_ENDPOINT);
  endpoint.hostname=`${S3_BUCKET}.${endpoint.hostname}`;
  const summary=await verifyObjectLengths(rows,key=>aws.fetch(new URL(key.split('/').map(encodeURIComponent).join('/'),endpoint).toString(),
    {method:'HEAD',redirect:'manual',signal:AbortSignal.timeout(2500)}));
  console.log(`OBJECTS|${dbCount}|${summary.checked}|${summary.missing}|${summary.badLength}|${summary.errors}`);
  if (summary.missing || summary.badLength || summary.errors) process.exitCode=3;
}

if (process.argv[1] && (process.argv[1]==='-' || pathToFileURL(process.argv[1]).href===import.meta.url)) {
  main().catch(()=>{ console.log('OBJECTS|verification_unavailable'); process.exitCode=2; });
}
