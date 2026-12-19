import { ensureSchema, LOCK_KEY } from "./core.mjs";
import { autoCutover } from "./cutover.mjs";
import { pool } from "./db";

const g = globalThis as unknown as {
  __accountsSetup?: Promise<void> | null;
  __accountsSetupDone?: boolean;
};

/**
 * Creates or upgrades the accounts tables, then hands the old shared board
 * to the owner if that hasn't happened (see cutover.mjs). Safe to call
 * repeatedly and from several instances at once: one run per process at a
 * time, and an advisory lock across processes. Rejects if the schema
 * couldn't be set up (the next call tries again).
 */
export function ensureAccounts(): Promise<void> {
  if (g.__accountsSetupDone) return Promise.resolve();
  g.__accountsSetup ??= run().then(
    () => {
      g.__accountsSetupDone = true;
    },
    (err) => {
      g.__accountsSetup = null;
      throw err;
    },
  );
  return g.__accountsSetup;
}

async function run() {
  const c = await pool().connect();
  try {
    await c.query("begin");
    try {
      await c.query("select pg_advisory_xact_lock($1)", [LOCK_KEY]);
      const upgraded = await ensureSchema(c);
      await c.query("commit");
      if (upgraded) console.log("accounts: upgraded the database to boards (each account's content is now its first board)");
    } catch (err) {
      await c.query("rollback").catch(() => {});
      throw err;
    }
    // The schema is ready whatever happens here: a failed hand-over leaves
    // the legacy board untouched and is tried again at the next start.
    try {
      await autoCutover(c, (m) => console.warn(`accounts: ${m}`));
    } catch (err) {
      const code = (err as { code?: string } | null)?.code;
      console.error(`accounts: handing the old shared board to the owner failed${code ? ` (database error ${code})` : ""}; nothing changed.`);
    }
  } finally {
    c.release();
  }
}
