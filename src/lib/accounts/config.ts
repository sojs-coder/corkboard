/**
 * Accounts mode is off unless ACCOUNTS_MODE is exactly "on". Off, the app
 * behaves as before: one board, AUTH_PASSWORD, API_KEY and MCP_API_KEY.
 *
 * On, it runs only on the Postgres backend, and only once the cutover
 * (scripts/accounts.mjs migrate --apply) has completed. Anything else
 * fails closed: every board route answers 503 rather than fall back to the
 * single shared board.
 */
export type AccountsConfig =
  | { mode: "off" }
  | { mode: "on"; databaseUrl: string }
  | { mode: "misconfigured"; reason: string };

export function accountsConfig(): AccountsConfig {
  const raw = process.env.ACCOUNTS_MODE;
  if (raw === undefined || raw === "" || raw === "off") return { mode: "off" };
  if (raw !== "on") return { mode: "misconfigured", reason: 'ACCOUNTS_MODE must be "on" or "off"' };
  const backend = (process.env.BOARD_BACKEND ?? (process.env.DATABASE_URL ? "postgres" : "local")).toLowerCase();
  if (backend !== "postgres") return { mode: "misconfigured", reason: "accounts mode needs the Postgres backend" };
  const url = process.env.DATABASE_URL;
  if (!url) return { mode: "misconfigured", reason: "accounts mode needs DATABASE_URL" };
  return { mode: "on", databaseUrl: url };
}

export const accountsOn = () => accountsConfig().mode !== "off";
