import type { Handle, ServerInit } from "@sveltejs/kit/hooks";
import { accountsConfig } from "#lib/accounts/config";
import { ensureAccounts } from "#lib/accounts/setup";
import { startGoogleSync } from "#lib/google/tasks";
import { startGithubSync } from "#lib/accounts/github";
import { startFeedSync } from "#lib/accounts/feeds";

// Accounts: create or upgrade the tables and hand the old shared board to
// the owner before the first request. A failure here isn't fatal: accounts
// routes answer 503 and setup is retried (see accountsReady).
export const init: ServerInit = async () => {
  const cfg = accountsConfig();
  if (cfg.mode === "misconfigured") console.warn(`Accounts are misconfigured (${cfg.reason}); board routes answer 503.`);
  if (cfg.mode !== "on") return;
  // GOOGLE_SYNC=off: a local dev server on the production database leaves the background sync to production.
  if (process.env.GOOGLE_SYNC !== "off") {
    startGoogleSync();
    startGithubSync();
    startFeedSync();
  }
  try {
    await ensureAccounts();
  } catch (err) {
    const code = (err as { code?: string } | null)?.code;
    console.error(`accounts: database setup failed${code ? ` (${code})` : ""}; will retry on the next request.`);
  }
};

// Sent on every response; replaces the headers() block of the old next.config.ts.
const SECURITY_HEADERS: Record<string, string> = {
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "same-origin",
};

export const handle: Handle = async ({ event, resolve }) => {
  let response = await resolve(event);
  try {
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) response.headers.set(k, v);
  } catch {
    // A Response from fetch() has immutable headers: copy it, then set them.
    response = new Response(response.body, response);
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) response.headers.set(k, v);
  }
  return response;
};
