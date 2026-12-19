import { gfetch, googleAccounts } from "./auth";

/** Every connected Google account's calendars merged into one stream of events. */

const API = "https://www.googleapis.com/calendar/v3";

export type CalendarInfo = { key: string; googleAccountId: string; email: string; id: string; name: string; color: string; primary: boolean; canWrite: boolean };
export type Attendee = { email: string; name?: string; status?: string; self?: boolean; organizer?: boolean };
export type CalEvent = {
  id: string;
  calendarKey: string;
  title: string;
  /** ISO datetime, or YYYY-MM-DD for all-day. */
  start: string;
  end: string;
  allDay: boolean;
  location?: string;
  description?: string;
  link?: string;
  /** Video call link: Meet, the conference entry point, or a Zoom/Meet/Teams URL in the location or notes. https only. */
  joinUrl?: string;
  /** Names of every calendar this event was found on, after merging duplicates. */
  calendars?: string[];
  iCalUID?: string;
  organizer?: string;
  attendees: Attendee[];
  status?: string;
};

type GCal = { id: string; summary: string; summaryOverride?: string; backgroundColor?: string; primary?: boolean; selected?: boolean; hidden?: boolean; accessRole: string };
type GEvent = {
  id: string; iCalUID?: string; status?: string; summary?: string; location?: string; description?: string; htmlLink?: string; hangoutLink?: string;
  start?: { date?: string; dateTime?: string }; end?: { date?: string; dateTime?: string };
  organizer?: { email?: string; displayName?: string };
  attendees?: { email: string; displayName?: string; responseStatus?: string; self?: boolean; organizer?: boolean }[];
  conferenceData?: { entryPoints?: { entryPointType: string; uri: string }[] };
};

const JOIN_HOST = /(^|\.)(zoom\.us|meet\.google\.com|teams\.microsoft\.com|teams\.live\.com|whereby\.com|webex\.com)$/i;

const safeUrl = (u: string | undefined): string | undefined => {
  if (!u) return undefined;
  try {
    const url = new URL(u);
    return url.protocol === "https:" ? url.href : undefined;
  } catch {
    return undefined;
  }
};

/** The first https link in free text whose host is a known video service. */
export function findJoinUrl(text: string | undefined): string | undefined {
  for (const m of (text ?? "").matchAll(/https:\/\/[^\s"'<>()]+/g)) {
    const u = safeUrl(m[0].replace(/&amp;/g, "&").replace(/[.,;:!?]+$/, ""));
    if (u && JOIN_HOST.test(new URL(u).hostname)) return u;
  }
  return undefined;
}

const joinUrlOf = (e: GEvent): string | undefined =>
  safeUrl(e.hangoutLink) ??
  safeUrl(e.conferenceData?.entryPoints?.find((p) => p.entryPointType === "video")?.uri) ??
  findJoinUrl(e.location) ??
  findJoinUrl(e.description);

const toEvent = (e: GEvent, calendarKey: string): CalEvent | null => {
  const start = e.start?.dateTime ?? e.start?.date;
  const end = e.end?.dateTime ?? e.end?.date ?? start;
  if (!start || !end || e.status === "cancelled") return null;
  return {
    id: e.id, calendarKey, title: e.summary || "(no title)", start, end, allDay: !e.start?.dateTime,
    location: e.location, description: e.description, link: e.htmlLink, joinUrl: joinUrlOf(e), iCalUID: e.iCalUID,
    organizer: e.organizer?.displayName ?? e.organizer?.email,
    attendees: (e.attendees ?? []).map((a) => ({ email: a.email, name: a.displayName, status: a.responseStatus, self: a.self, organizer: a.organizer })),
    status: e.status,
  };
};

const isHoliday = (calendarKey: string) => /holiday/i.test(calendarKey);

/**
 * One event per real event: the same meeting on several calendars or accounts,
 * or the same holiday from several holiday calendars, is kept once. Two events
 * match on iCalUID + start, or on normalised title + start + end. The kept one
 * has a call link if any does, else comes from a non-holiday calendar.
 */
export function mergeDuplicates(events: CalEvent[], calendars: CalendarInfo[]): CalEvent[] {
  const name = new Map(calendars.map((c) => [c.key, c.name]));
  const score = (e: CalEvent) => (e.joinUrl ? 2 : 0) + (isHoliday(e.calendarKey) ? 0 : 1);
  const at = (s: string) => Date.parse(s) || s;
  const byKey = new Map<string, CalEvent>();
  const out: CalEvent[] = [];
  for (const e of events) {
    const keys = [`t|${e.title.trim().replace(/\s+/g, " ").toLowerCase()}|${at(e.start)}|${at(e.end)}`];
    if (e.iCalUID) keys.push(`u|${e.iCalUID}|${at(e.start)}`);
    const own: CalEvent = { ...e, calendars: [name.get(e.calendarKey) ?? ""].filter(Boolean) };
    const hit = keys.map((k) => byKey.get(k)).find((x) => x);
    if (!hit) {
      out.push(own);
      for (const k of keys) byKey.set(k, own);
      continue;
    }
    const sources = [...new Set([...(hit.calendars ?? []), ...(own.calendars ?? [])])];
    const joinUrl = hit.joinUrl ?? own.joinUrl;
    if (score(own) > score(hit)) Object.assign(hit, own);
    hit.joinUrl = joinUrl;
    hit.calendars = sources;
    for (const k of keys) byKey.set(k, hit);
  }
  return out;
}

/** Events between two instants from every shown calendar of every connected account. Failures per account land in `errors`. */
export async function listEvents(accountId: string, timeMin: string, timeMax: string) {
  const accounts = await googleAccounts(accountId);
  const calendars: CalendarInfo[] = [];
  const events: CalEvent[] = [];
  const errors: string[] = [];
  await Promise.all(accounts.map(async (ga) => {
    try {
      const list = await gfetch<{ items?: GCal[] }>(accountId, ga.id, `${API}/users/me/calendarList?maxResults=250`);
      const cals = (list.items ?? []).filter((c) => !c.hidden && (c.selected || c.primary));
      await Promise.all(cals.map(async (c) => {
        const info: CalendarInfo = {
          key: `${ga.id}:${c.id}`, googleAccountId: ga.id, email: ga.email, id: c.id, name: c.summaryOverride ?? c.summary,
          color: c.backgroundColor ?? "#9bc7ff", primary: !!c.primary, canWrite: c.accessRole === "owner" || c.accessRole === "writer",
        };
        calendars.push(info);
        const q = new URLSearchParams({ singleEvents: "true", orderBy: "startTime", timeMin, timeMax, maxResults: "500" });
        const r = await gfetch<{ items?: GEvent[] }>(accountId, ga.id, `${API}/calendars/${encodeURIComponent(c.id)}/events?${q}`);
        for (const e of r.items ?? []) { const ev = toEvent(e, info.key); if (ev) events.push(ev); }
      }));
    } catch (err) {
      errors.push(`${ga.email}: ${(err as Error).message}`);
    }
  }));
  calendars.sort((a, b) => a.email.localeCompare(b.email) || Number(b.primary) - Number(a.primary) || a.name.localeCompare(b.name));
  // Stable order before merging, so the same copy wins every time.
  events.sort((a, b) => a.calendarKey.localeCompare(b.calendarKey) || a.id.localeCompare(b.id));
  return { accounts: accounts.map((a) => ({ id: a.id, email: a.email })), calendars, events: mergeDuplicates(events, calendars), errors };
}

export type NewEvent = { googleAccountId: string; calendarId: string; title: string; start: string; end: string; allDay: boolean; location?: string; attendees?: string[] };

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function cleanNewEvent(input: unknown): NewEvent | null {
  if (!input || typeof input !== "object") return null;
  const o = input as Record<string, unknown>;
  const str = (k: string, max = 500) => (typeof o[k] === "string" ? (o[k] as string).trim().slice(0, max) : "");
  const allDay = o.allDay === true;
  const start = str("start", 40), end = str("end", 40);
  const valid = (s: string) => (allDay ? DATE.test(s) : !Number.isNaN(Date.parse(s)));
  const title = str("title");
  if (!title || !str("googleAccountId", 64) || !valid(start) || !valid(end) || Date.parse(end) < Date.parse(start)) return null;
  const attendees = Array.isArray(o.attendees) ? o.attendees.filter((a): a is string => typeof a === "string" && a.includes("@")).slice(0, 50) : [];
  return { googleAccountId: str("googleAccountId", 64), calendarId: str("calendarId", 300) || "primary", title, start, end, allDay, location: str("location") || undefined, attendees };
}

export async function createEvent(accountId: string, e: NewEvent): Promise<CalEvent | null> {
  const when = (s: string) => (e.allDay ? { date: s } : { dateTime: new Date(s).toISOString() });
  const body = {
    summary: e.title, location: e.location, start: when(e.start),
    // Google's all-day end is exclusive: the day after.
    end: e.allDay ? { date: new Date(Date.parse(e.end) + 86_400_000).toISOString().slice(0, 10) } : when(e.end),
    attendees: e.attendees?.map((email) => ({ email })),
  };
  const g = await gfetch<GEvent>(accountId, e.googleAccountId, `${API}/calendars/${encodeURIComponent(e.calendarId)}/events`, { method: "POST", json: body });
  return toEvent(g, `${e.googleAccountId}:${e.calendarId}`);
}
