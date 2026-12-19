import type { RequestHandler } from "./$types";
import { accountAccess } from "#lib/access";
import { googleConfigured, GoogleError } from "#lib/google/auth";
import { cleanNewEvent, createEvent, listEvents } from "#lib/google/calendar";

const NO_STORE = { "Cache-Control": "no-store" };
const MAX_RANGE = 62 * 86_400_000;

/** ?from=&to= (ISO): events from every connected Google account's calendars, plus the calendars themselves. */
export const GET: RequestHandler = async ({ request: req, url }) => {
  const access = await accountAccess(req, "read");
  if ("denied" in access) return access.denied;
  const from = Date.parse(url.searchParams.get("from") ?? ""), to = Date.parse(url.searchParams.get("to") ?? "");
  if (Number.isNaN(from) || Number.isNaN(to) || to <= from || to - from > MAX_RANGE)
    return Response.json({ error: "Give from and to, at most 62 days apart." }, { status: 400, headers: NO_STORE });
  if (!googleConfigured()) return Response.json({ configured: false, accounts: [], calendars: [], events: [], errors: [] }, { headers: NO_STORE });
  const out = await listEvents(access.account.id, new Date(from).toISOString(), new Date(to).toISOString());
  return Response.json({ configured: true, ...out }, { headers: NO_STORE });
};

/** Quick add: { googleAccountId, calendarId?, title, start, end, allDay?, location?, attendees? }. */
export const POST: RequestHandler = async ({ request: req }) => {
  const access = await accountAccess(req, "write");
  if ("denied" in access) return access.denied;
  const input = cleanNewEvent(await req.json().catch(() => null));
  if (!input) return Response.json({ error: "An event needs a title, an account and a start before its end." }, { status: 400, headers: NO_STORE });
  try {
    return Response.json(await createEvent(access.account.id, input), { status: 201, headers: NO_STORE });
  } catch (err) {
    const status = err instanceof GoogleError && err.status < 500 ? 400 : 502;
    return Response.json({ error: (err as Error).message }, { status, headers: NO_STORE });
  }
};
