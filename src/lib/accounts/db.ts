import { Pool } from "pg";
import { accountsConfig } from "./config";

const g = globalThis as unknown as {
  __accountsPool?: Pool;
  __accountsReadyUntil?: number;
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

const READY_TTL_MS = 15_000;

/**
 * True once the cutover has completed and the legacy tables are frozen.
 * Until then (or after a rollback) accounts mode serves nothing. A positive
 * answer is cached for a few seconds; a negative one never is.
 */
export async function accountsReady(): Promise<boolean> {
  if (accountsConfig().mode !== "on") return false;
  if ((g.__accountsReadyUntil ?? 0) > Date.now()) return true;
  try {
    const r = await pool().query<{ ok: boolean }>(
      "select fenced as ok from cb_cutover where id = 1 and exists (select 1 from cb_accounts where is_owner)",
    );
    if (r.rows[0]?.ok === true) {
      g.__accountsReadyUntil = Date.now() + READY_TTL_MS;
      return true;
    }
  } catch {
    // Missing tables or no database: not ready.
  }
  if (!g.__accountsWarned) {
    g.__accountsWarned = true;
    console.warn("Accounts mode is on but the cutover has not completed; serving 503.");
  }
  return false;
}
