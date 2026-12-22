import { error, redirect } from "@sveltejs/kit";
import type { PageServerLoad } from "./$types";
import { currentAccount } from "#lib/access";
import { accountsConfig } from "#lib/accounts/config";
import { people } from "#lib/accounts/contacts";
import { accountsReady } from "#lib/accounts/db";
import { pulledPrs } from "#lib/accounts/github";
import { listSessions } from "#lib/accounts/sessions";
import { listTasks } from "#lib/accounts/sheets";
import { contactKey } from "#lib/contacts";
import { googleAccounts, googleConfigured } from "#lib/google/auth";
import { listEvents } from "#lib/google/calendar";
import { ACCOUNT_COLORS, inbox, personEmails, readActivity, refreshActivity, type Activity } from "#lib/google/gmail";

const HOUR = 3_600_000;
const COLD_DAYS = 21;
const MAX_PEOPLE_Q = 60;

/** The promise's value, or `fallback` if it fails or takes longer than `ms`. Google never fails the page. */
function within<T>(p: Promise<T>, ms: number, fallback: T, what: string): Promise<T> {
  const safe = p.catch((e) => {
    console.error(`today: ${what}:`, (e as Error).message);
    return fallback;
  });
  return Promise.race([safe, new Promise<T>((r) => setTimeout(() => r(fallback), ms))]);
}

/**
 * One screen for the day: calendar events around now (the browser picks
 * today's in its own time zone), open tasks, open pull requests, unread mail from People and who's going cold.
 */
export const load: PageServerLoad = async () => {
  const cfg = accountsConfig();
  if (cfg.mode === "off") error(404, "Not found");
  if (cfg.mode !== "on" || !(await accountsReady())) return { unavailable: true as const };
  const account = await currentAccount();
  if (!account) redirect(307, "/login");
  const id = account.id;

  const configured = googleConfigured();
  const [ppl, allTasks, sessions, pulls, gaccounts] = await Promise.all([
    people(id),
    listTasks(id),
    listSessions(id, 60),
    pulledPrs(id),
    configured ? googleAccounts(id).catch(() => []) : Promise.resolve([]),
  ]);
  const emails = personEmails(ppl);
  const nameOf = new Map(emails.map((e) => [e.email, e.name]));
  const connected = gaccounts.length > 0;
  const now = Date.now();

  const [cal, mail] = await Promise.all([
    connected
      ? within(listEvents(id, new Date(now - 36 * HOUR).toISOString(), new Date(now + 36 * HOUR).toISOString()), 8000, null, "calendar")
      : null,
    connected && emails.length
      ? within(
          inbox(id, gaccounts, { unread: true, q: `from:{${emails.slice(0, MAX_PEOPLE_Q).map((p) => p.email.replace(/[{}()"\s]/g, "")).join(" ")}}` }),
          8000, null, "mail")
      : null,
    // Last contact: refresh stale rows, but don't hold the page for it; the rest lands on the next visit.
    connected && emails.length ? within(refreshActivity(id, gaccounts, emails), 4000, undefined, "activity") : null,
  ]);
  const activity: Activity[] = connected ? await readActivity(id, emails).catch(() => []) : [];

  // Open tasks, trimmed to what the page shows.
  const open = allTasks.filter((t) => t.status !== "done");
  const openFor = new Map<string, number>();
  for (const t of open) for (const p of t.people) openFor.set(contactKey(p), (openFor.get(contactKey(p)) ?? 0) + 1);
  const tasks = open
    .filter((t) => t.due || t.hardDue || t.status === "doing" || t.people.length)
    .slice(0, 400)
    .map((t) => ({
      id: t.id, title: t.title, status: t.status, due: t.due, hardDue: t.hardDue, boardId: t.boardId, people: t.people,
      github: t.github ? { repo: t.github.repo, issue: t.github.issue ?? null, pr: t.github.pr ?? null, url: t.github.url ?? null } : null,
    }));

  // Every open PR in the tracked repos, plus those of Claude sessions in repos no board tracks.
  const prKey = (repo: string, n: number) => `${repo.toLowerCase()}#${n}`;
  const prTasks = new Map(allTasks.flatMap((t) => (t.github?.pr ? [[prKey(t.github.repo, t.github.pr), t.github] as const] : [])));
  const sessionOf = new Map<string, string>(); // newest first, so the first one stays
  const extra: { repo: string; n: number; title: string; url: string }[] = [];
  const pinned = new Set(pulls.map((p) => prKey(p.repo, p.n)));
  for (const s of sessions) {
    const g = s.task?.github;
    if (!s.task || !g?.pr) continue;
    const k = prKey(g.repo, g.pr);
    if (sessionOf.has(k)) continue;
    sessionOf.set(k, s.url);
    if (!pinned.has(k) && s.task.status !== "done" && g.state === "open")
      extra.push({ repo: g.repo, n: g.pr, title: s.task.title, url: g.url ?? `https://github.com/${g.repo}/pull/${g.pr}` });
  }
  const reviews = [...pulls.filter((p) => !p.closed), ...extra].map((p) => {
    const k = prKey(p.repo, p.n), g = prTasks.get(k);
    return { key: k, title: p.title, repo: p.repo, pr: p.n, prUrl: p.url, session: sessionOf.get(k) ?? null, ci: g?.ci ?? null, review: g?.review ?? null, draft: !!g?.draft };
  });

  // People, keyed for matching attendees and senders by email.
  const actBy = new Map(activity.map((a) => [a.email, a]));
  const persons = ppl
    .map((p) => {
      const mine = emails.filter((e) => e.name === p.name).map((e) => e.email);
      const acts = mine.map((e) => actBy.get(e)).filter((a): a is Activity => !!a && a.lastAt != null).sort((a, b) => b.lastAt! - a.lastAt!);
      const last = acts[0];
      return {
        name: p.name, emails: mine, boards: p.boards.map((b) => ({ id: b.id, name: b.name })), openTasks: openFor.get(contactKey(p.name)) ?? 0,
        lastAt: last?.lastAt ?? null, lastSubject: last?.lastSubject ?? "", direction: last?.direction ?? null,
        threads: mine.reduce((n, e) => n + (actBy.get(e)?.threads ?? 0), 0),
      };
    })
    .filter((p) => p.emails.length);

  // Going cold: we've written before, but not for COLD_DAYS. Open tasks with them first.
  const cold = persons
    .filter((p) => p.lastAt != null && now - p.lastAt > COLD_DAYS * 24 * HOUR)
    .sort((a, b) => b.openTasks - a.openTasks || a.lastAt! - b.lastAt!)
    .slice(0, 8)
    .map((p) => p.name);

  const colorOf = new Map(cal?.calendars.map((c) => [c.key, c.color]) ?? []);
  const events = (cal?.events ?? []).map((e) => ({
    id: e.id + e.calendarKey, title: e.title, start: e.start, end: e.end, allDay: e.allDay, joinUrl: e.joinUrl ?? null, location: e.location ?? null,
    link: e.link ?? null, color: colorOf.get(e.calendarKey) ?? "#9bc7ff", calendars: e.calendars ?? [],
    attendees: e.attendees.filter((a) => !a.self).slice(0, 30).map((a) => ({ email: a.email.toLowerCase(), name: a.name ?? null })),
  }));

  const acctColor = new Map(gaccounts.map((a, i) => [a.id, ACCOUNT_COLORS[i % ACCOUNT_COLORS.length]]));
  const threads = (mail?.threads ?? []).slice(0, 25).map((t) => ({
    id: t.id, account: t.account, color: acctColor.get(t.account) ?? "#888", from: t.from, person: nameOf.get(t.from.email) ?? null,
    subject: t.subject, snippet: t.snippet, date: t.date,
  }));

  return {
    unavailable: false as const,
    google: { configured, connected, calendar: cal != null, mail: mail != null, errors: (cal?.errors.length ?? 0) + (mail?.errors.length ?? 0) },
    events, tasks, reviews, persons, cold, threads,
  };
};
