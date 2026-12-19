import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

// Secrets at rest (GitHub, Google and routine tokens), sealed with SECRETS_KEY (AES-256-GCM).
const secretKey = () => {
  const s = process.env.SECRETS_KEY;
  return s && s.length >= 32 ? createHash("sha256").update(s).digest() : null;
};
export const canStoreTokens = () => !!secretKey();

export function seal(text: string): string {
  const key = secretKey();
  if (!key) throw new Error("SECRETS_KEY is not set");
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([c.update(text, "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString("base64url");
}

export function unseal(sealed: string): string | null {
  const key = secretKey();
  if (!key) return null;
  try {
    const b = Buffer.from(sealed, "base64url");
    const d = createDecipheriv("aes-256-gcm", key, b.subarray(0, 12));
    d.setAuthTag(b.subarray(12, 28));
    return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString("utf8");
  } catch {
    return null;
  }
}

