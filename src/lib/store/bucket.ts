import { AwsClient } from "aws4fetch";

/**
 * File bytes in an S3-compatible bucket (Railway Storage Buckets), keyed
 * `<board>/<file id>`. Postgres keeps only the file's details. Off unless
 * S3_BUCKET, S3_ENDPOINT, S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY are set.
 */
export type Bucket = {
  put(key: string, data: Uint8Array, mime: string): Promise<void>;
  get(key: string): Promise<Uint8Array | null>;
  remove(keys: string[]): Promise<void>;
};

let cached: Bucket | null | undefined;

export function bucket(): Bucket | null {
  if (cached !== undefined) return cached;
  const { S3_BUCKET, S3_ENDPOINT, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY, S3_REGION } = process.env;
  if (!S3_BUCKET || !S3_ENDPOINT || !S3_ACCESS_KEY_ID || !S3_SECRET_ACCESS_KEY) return (cached = null);
  const aws = new AwsClient({
    accessKeyId: S3_ACCESS_KEY_ID,
    secretAccessKey: S3_SECRET_ACCESS_KEY,
    service: "s3",
    region: S3_REGION || "auto",
  });
  // Virtual-hosted style: https://<bucket>.<endpoint host>/<key>
  const base = new URL(S3_ENDPOINT);
  base.hostname = `${S3_BUCKET}.${base.hostname}`;
  const url = (key: string) => new URL(key.split("/").map(encodeURIComponent).join("/"), base).toString();
  const fail = async (what: string, res: Response) => {
    throw new Error(`bucket ${what} failed: ${res.status} ${(await res.text()).slice(0, 200)}`);
  };
  return (cached = {
    async put(key, data, mime) {
      const res = await aws.fetch(url(key), { method: "PUT", body: data as Uint8Array<ArrayBuffer>, headers: { "content-type": mime } });
      if (!res.ok) await fail("put", res);
    },
    async get(key) {
      const res = await aws.fetch(url(key));
      if (res.status === 404) return null;
      if (!res.ok) await fail("get", res);
      return new Uint8Array(await res.arrayBuffer());
    },
    async remove(keys) {
      // ponytail: one DELETE per key; fine for a photo's 4 objects. Use DeleteObjects for bulk.
      await Promise.all(
        keys.map(async (k) => {
          const res = await aws.fetch(url(k), { method: "DELETE" });
          if (!res.ok && res.status !== 404) await fail("delete", res);
        }),
      );
    },
  });
}
