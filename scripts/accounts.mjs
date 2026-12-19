#!/usr/bin/env node
// Accounts cutover for the Postgres backend, by hand. The server does the
// same at start (see src/lib/accounts/setup.ts), so this is for checking,
// re-applying and rolling back. It reads DATABASE_URL, OWNER_EMAIL and
// AUTH_PASSWORD from its own environment.
//
//   node scripts/accounts.mjs status             read-only report
//   node scripts/accounts.mjs migrate            dry run: read-only counts and checks
//   node scripts/accounts.mjs migrate --apply    copy the board to the owner account and freeze the legacy tables
//   node scripts/accounts.mjs rollback           dry run: what a rollback would leave behind
//   node scripts/accounts.mjs rollback --apply   unfreeze the legacy tables (data in cb_* is kept)
//
// It never prints, logs or stores the owner's email or password. See
// docs/accounts-cutover.md for the full procedure.
import pg from "pg";
import { migrate, Refused, rollback, status } from "../src/lib/accounts/cutover.mjs";

function out(line) {
  process.stdout.write(`${line}\n`);
}

async function main() {
  const [cmd, ...flags] = process.argv.slice(2);
  const apply = flags.includes("--apply");
  if (!["status", "migrate", "rollback"].includes(cmd ?? "") || flags.some((f) => f !== "--apply")) {
    out("usage: node scripts/accounts.mjs status | migrate [--apply] | rollback [--apply]");
    return 2;
  }
  const url = process.env.DATABASE_URL;
  if (!url) throw new Refused("DATABASE_URL is not set. Accounts need the Postgres backend.");
  const backend = (process.env.BOARD_BACKEND ?? "postgres").toLowerCase();
  if (backend !== "postgres") throw new Refused(`BOARD_BACKEND is ${backend}; accounts support only postgres.`);
  const ssl = process.env.PGSSL === "true" ? { rejectUnauthorized: false } : undefined;
  const c = new pg.Client({ connectionString: url, ssl, application_name: "corkboard-cutover" });
  await c.connect();
  try {
    if (cmd === "status") return await status(c, out);
    if (cmd === "migrate") return await migrate(c, apply, out);
    return await rollback(c, apply, out);
  } finally {
    await c.end();
  }
}

main().then(
  (code) => process.exit(code),
  (err) => {
    // Our own messages are safe to print; anything else only by kind, since
    // driver errors can quote parameters.
    if (err instanceof Refused) out(`refused: ${err.message}`);
    else out(`failed: ${err?.code ? `database error ${err.code}` : err?.name ?? "error"}; nothing was committed.`);
    process.exit(1);
  },
);
