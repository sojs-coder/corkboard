// One-off: move upload bytes from Postgres (cb_files.data) into the bucket.
// Each file is uploaded, read back and compared before its bytes are cleared
// from the database, so a failure part-way leaves every file readable.
// Safe to re-run. Run where DATABASE_URL and S3_* are set:
//   railway ssh -- node scripts/move-files-to-bucket.mjs
import pg from "pg";
import { AwsClient } from "aws4fetch";

const { DATABASE_URL, S3_BUCKET, S3_ENDPOINT, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY, S3_REGION } = process.env;
if (!DATABASE_URL || !S3_BUCKET || !S3_ENDPOINT || !S3_ACCESS_KEY_ID || !S3_SECRET_ACCESS_KEY) {
  throw new Error("needs DATABASE_URL and S3_BUCKET, S3_ENDPOINT, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY");
}
const aws = new AwsClient({ accessKeyId: S3_ACCESS_KEY_ID, secretAccessKey: S3_SECRET_ACCESS_KEY, service: "s3", region: S3_REGION || "auto" });
const base = new URL(S3_ENDPOINT);
base.hostname = `${S3_BUCKET}.${base.hostname}`;
const url = (key) => new URL(key.split("/").map(encodeURIComponent).join("/"), base).toString();

const db = new pg.Pool({ connectionString: DATABASE_URL });
await db.query("alter table cb_files alter column data drop not null");
const { rows } = await db.query("select board_id, id, mime from cb_files where data is not null");
console.log(`${rows.length} files to move`);
let moved = 0;
for (const r of rows) {
  const key = `${r.board_id}/${r.id}`;
  const { rows: [f] } = await db.query("select data from cb_files where board_id = $1 and id = $2 and data is not null", [r.board_id, r.id]);
  if (!f) continue;
  const put = await aws.fetch(url(key), { method: "PUT", body: f.data, headers: { "content-type": r.mime } });
  if (!put.ok) throw new Error(`put ${key}: ${put.status} ${await put.text()}`);
  const back = await aws.fetch(url(key));
  const got = Buffer.from(await back.arrayBuffer());
  if (!back.ok || !got.equals(f.data)) throw new Error(`read-back mismatch for ${key}; database left as is`);
  await db.query("update cb_files set data = null where board_id = $1 and id = $2", [r.board_id, r.id]);
  moved++;
}
console.log(`moved ${moved}`);
await db.end();
