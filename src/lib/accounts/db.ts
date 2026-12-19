import { Pool } from "pg";
import { accountsConfig } from "./config";

const g = globalThis as unknown as {
  __accountsPool?: Pool;
  __accountsReady?: boolean;
  __accountsRetryAt?: number;
  __accountsWarned?: boolean;
};

/** One pool per process, shared by every route bundle. Accounts mode only. */
export function pool(): Pool {
  const cfg = accountsConfig();
  if (cfg.mode !== "on") throw new Error("accounts mode is not on");
  if (!g.__accountsPool) {
    const ssl = process.env.PGSSL === "true" ? { rejectUnauthorized: false } : undefined;
    g.__accountsPool = new Pool({ connectionString: cfg.databaseUrl, ssl, max: 10 });
    // An idle client error would otherwise crash the process.
    g.__accountsPool.on("error", () => console.error("accounts: idle database client failed"));
  }
  return g.__accountsPool;
}

const RETRY_MS = 5_000;

/**
 * True once accounts are on and the schema is in place (created or upgraded
 * by ensureAccounts, normally at server start). If start-up setup failed,
 * for instance because the database was down, it is retried here at most
 * every few seconds; until it succeeds accounts routes answer 503.
 */
export async function accountsReady(): Promise<boolean> {
  if (accountsConfig().mode !== "on") return false;
  if (g.__accountsReady) return true;
  if ((g.__accountsRetryAt ?? 0) > Date.now()) return false;
  try {
    // Imported here: setup imports this module for the pool.
    const { ensureAccounts } = await import("./setup");
    await ensureAccounts();
    g.__accountsReady = true;
    return true;
  } catch (err) {
    g.__accountsRetryAt = Date.now() + RETRY_MS;
    if (!g.__accountsWarned) {
      g.__accountsWarned = true;
      const code = (err as { code?: string } | null)?.code;
      console.warn(`Accounts aren't ready: database setup failed${code ? ` (${code})` : ""}; serving 503 and retrying.`);
    }
    return false;
  }
}
