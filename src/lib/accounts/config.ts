/**
 * Accounts are on whenever the board lives in Postgres (DATABASE_URL set,
 * BOARD_BACKEND unset or "postgres"): sign-up, sign-in, boards and share
 * codes, with the tables created at server start. ACCOUNTS_MODE=off forces
 * the old single-board mode (AUTH_PASSWORD, API_KEY, MCP_API_KEY); the
 * local-file and Supabase backends always use it.
 *
 * ACCOUNTS_MODE=on is accepted but not needed. Asked for where it can't
 * work, or set to anything else, it is "misconfigured": every board route
 * answers 503 rather than fall back to the single shared board.
 */
export type AccountsConfig =
  | { mode: "off" }
  | { mode: "on"; databaseUrl: string }
  | { mode: "misconfigured"; reason: string };

export function accountsConfig(): AccountsConfig {
  const raw = process.env.ACCOUNTS_MODE ?? "";
  if (raw === "off") return { mode: "off" };
  if (raw !== "" && raw !== "on") return { mode: "misconfigured", reason: 'ACCOUNTS_MODE must be "on", "off" or unset' };
  const explicit = raw === "on";
  const url = process.env.DATABASE_URL;
  const backend = (process.env.BOARD_BACKEND ?? (url ? "postgres" : "local")).toLowerCase();
  if (backend !== "postgres") {
    return explicit ? { mode: "misconfigured", reason: "accounts need the Postgres backend" } : { mode: "off" };
  }
  if (!url) return explicit ? { mode: "misconfigured", reason: "accounts need DATABASE_URL" } : { mode: "off" };
  return { mode: "on", databaseUrl: url };
}

export const accountsOn = () => accountsConfig().mode !== "off";
