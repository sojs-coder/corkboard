<script lang="ts">
  import { onMount } from "svelte";
  import { page } from "$app/state";
  import { invalidate, invalidateAll } from "$app/navigation";
  import Shell from "#lib/components/Shell.svelte";
  import Unavailable from "#lib/components/Unavailable.svelte";
  import PersonChip from "#lib/components/email/PersonChip.svelte";
  import { send } from "#lib/components/api";
  import { contactKey } from "#lib/contacts";
  import type { Nav } from "#lib/accounts/sheets";
  import type { PageProps } from "./$types";

  let { data }: PageProps = $props();
  const d = $derived(data.unavailable ? null : data);

  type Ev = NonNullable<typeof d>["events"][number];
  type Tk = NonNullable<typeof d>["tasks"][number];
  type Person = NonNullable<typeof d>["persons"][number];

  let now = $state(new Date());
  onMount(() => {
    const t = setInterval(() => (now = new Date()), 30_000);
    return () => clearInterval(t);
  });

  const DAY = 86_400_000;
  const pad = (n: number) => String(n).padStart(2, "0");
  const ymd = (x: Date) => `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`;
  const hm = (x: Date) => `${x.getHours()}:${pad(x.getMinutes())}`;
  const today = $derived(ymd(now));
  const dayStart = $derived(new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime());
  const shortDate = (s: string) => new Date(`${s}T12:00:00`).toLocaleDateString([], { month: "short", day: "numeric" });
  const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase();
  const ago = (t: number) => {
    const n = Math.floor((now.getTime() - t) / DAY);
    return n <= 0 ? "today" : `${n}d ago`;
  };
  const dur = (e: Ev) => {
    const m = Math.round((Date.parse(e.end) - Date.parse(e.start)) / 60_000);
    return m < 60 ? `${m}m` : m % 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m / 60}h`;
  };
  const host = (u: string) => {
    const h = new URL(u).hostname;
    return h.includes("zoom") ? "Zoom" : h.includes("meet.google") ? "Meet" : h.includes("teams") ? "Teams" : h;
  };

  const boards = $derived(new Map(((page.data.nav as Nav | null)?.boards ?? []).map((b) => [b.id, b])));
  const byEmail = $derived(new Map((d?.persons ?? []).flatMap((p) => p.emails.map((e) => [e, p] as [string, Person]))));
  const byName = $derived(new Map((d?.persons ?? []).map((p) => [contactKey(p.name), p])));

  // ---- schedule ----
  const isToday = (e: Ev) =>
    e.allDay ? e.start <= today && today < e.end : Date.parse(e.start) < dayStart + DAY && Date.parse(e.end) > dayStart;
  const schedule = $derived(
    (d?.events ?? []).filter(isToday).sort((a, b) => Number(b.allDay) - Number(a.allDay) || Date.parse(a.start) - Date.parse(b.start)),
  );
  const timed = $derived(schedule.filter((e) => !e.allDay));
  const nowIdx = $derived.by(() => {
    const i = timed.findIndex((e) => Date.parse(e.start) > now.getTime());
    return i < 0 ? timed.length : i;
  });
  const next = $derived(
    (d?.events ?? []).filter((e) => !e.allDay && Date.parse(e.end) > now.getTime()).sort((a, b) => Date.parse(a.start) - Date.parse(b.start))[0],
  );
  const countdown = $derived.by(() => {
    if (!next) return "";
    const m = Math.round((Date.parse(next.start) - now.getTime()) / 60_000);
    if (m <= 0) return "now";
    if (m < 60) return `in ${m}m`;
    if (m < 12 * 60) return `in ${Math.floor(m / 60)}h ${m % 60}m`;
    return new Date(next.start).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" });
  });

  let opened = $state<Set<string>>(new Set());
  let touched = $state(false);
  const isOpen = (e: Ev) => (touched ? opened.has(e.id) : e.id === next?.id);
  function toggle(e: Ev) {
    const s = touched ? new Set(opened) : new Set(next ? [next.id] : []);
    if (s.has(e.id)) s.delete(e.id);
    else s.add(e.id);
    opened = s;
    touched = true;
  }
  const guests = (e: Ev) => e.attendees.map((a) => ({ ...a, person: byEmail.get(a.email) ?? null }));
  // Shown until the reload brings the new person in.
  let added = $state(new Map<string, string>());
  function onAdded(email: string, name: string) {
    added = new Map(added).set(email, name);
    invalidateAll();
  }
  const tasksWith = (names: string[]) => {
    const keys = new Set(names.map(contactKey));
    return tasks.filter((t) => t.people.some((p) => keys.has(contactKey(p))));
  };

  // ---- do ----
  let statusOf = $state<Record<string, Tk["status"]>>({});
  const tasks = $derived((d?.tasks ?? []).map((t) => ({ ...t, status: statusOf[t.id] ?? t.status })));
  const groups = $derived.by(() => {
    const used = new Set<string>();
    const take = (f: (t: Tk) => boolean) => tasks.filter((t) => !used.has(t.id) && f(t)).map((t) => (used.add(t.id), t));
    return [
      { key: "hard", label: "Hard stop today", red: true, list: take((t) => t.hardDue === today) },
      { key: "over", label: "Overdue", red: true, list: take((t) => (!!t.hardDue && t.hardDue < today) || (!!t.due && t.due < today)) },
      { key: "today", label: "Due today", red: false, list: take((t) => t.due === today) },
      { key: "doing", label: "Doing", red: false, list: take((t) => t.status === "doing") },
    ].filter((g) => g.list.length);
  });
  const openCount = $derived(groups.reduce((n, g) => n + g.list.length, 0));

  let taskErr = $state("");
  async function cycle(t: Tk) {
    const nextStatus = t.status === "todo" ? "doing" : t.status === "doing" ? "done" : "todo";
    const before = t.status;
    statusOf = { ...statusOf, [t.id]: nextStatus };
    taskErr = "";
    try {
      await send("PATCH", `/api/tasks/${encodeURIComponent(t.id)}`, { status: nextStatus });
      invalidate("app:nav");
    } catch (e) {
      statusOf = { ...statusOf, [t.id]: before };
      taskErr = (e as Error).message;
    }
  }
  const dueText = (t: Tk) => {
    const x = t.hardDue && (!t.due || t.hardDue <= t.due) ? t.hardDue : t.due;
    return !x ? "" : x === today ? "today" : shortDate(x);
  };
  const dueRed = (t: Tk) => (!!t.hardDue && t.hardDue <= today) || (!!t.due && t.due < today);

  // ---- people ----
  let made = $state<Record<string, "busy" | "done" | "error">>({});
  async function toTask(th: NonNullable<typeof d>["threads"][number]) {
    const k = th.account + th.id;
    made = { ...made, [k]: "busy" };
    try {
      await send("POST", "/api/tasks", { title: th.subject.trim() || "(no subject)", people: th.person ? [th.person] : [] });
      made = { ...made, [k]: "done" };
      invalidate("app:nav");
    } catch {
      made = { ...made, [k]: "error" };
    }
  }
  const mailTime = (t: number) => {
    const x = new Date(t);
    if (ymd(x) === today) return hm(x);
    if (ymd(new Date(now.getTime() - DAY)) === ymd(x)) return "Yesterday";
    return now.getTime() - t < 6 * DAY ? x.toLocaleDateString([], { weekday: "short" }) : x.toLocaleDateString([], { month: "short", day: "numeric" });
  };
  const cold = $derived((d?.cold ?? []).map((n) => byName.get(contactKey(n))).filter((p): p is Person => !!p));
</script>

<svelte:head><title>Today</title></svelte:head>

{#snippet pchip(name: string, note?: string)}
  <span class="pp"><i>{initials(name)}</i>{name}{#if note}<span class="w"> · {note}</span>{/if}</span>
{/snippet}

{#snippet boardChip(id: string | null)}
  {@const b = id ? boards.get(id) : undefined}
  {#if b}<a class="bchip" href="/b/{encodeURIComponent(b.id)}"><b style:background={b.color}></b>{b.name}</a>{/if}
{/snippet}

{#snippet connect()}
  <p class="quiet">
    {#if d?.google.configured}<a href="/account">Connect Google</a> to see your calendar and mail here.{:else}Google isn't set up on this server.{/if}
  </p>
{/snippet}

{#if !d}
  <Unavailable />
{:else}
  <Shell>
    <header class="pagehead">
      <h1>Today</h1>
      <span class="tdate">{now.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" }).toUpperCase()}</span>
      <div class="hdr-tools">
        {#if next}
          <span class="lbl">Next</span>
          <b class="nexttitle">{next.title}</b>
          <span class="inn">{countdown}</span>
          {#if next.joinUrl}<a class="joinbtn" href={next.joinUrl} target="_blank" rel="noopener noreferrer">Join</a>{/if}
        {/if}
      </div>
    </header>

    <div class="tcols">
      <section class="tcol">
        <h2>Schedule<small>{d.google.connected ? `${timed.length} event${timed.length === 1 ? "" : "s"}` : ""}</small></h2>
        {#if !d.google.connected}
          {@render connect()}
        {:else if !d.google.calendar}
          <p class="quiet">Couldn't reach Google Calendar just now.</p>
        {:else}
          {#each schedule.filter((e) => e.allDay) as e (e.id)}
            <div class="ev allday"><span class="t">all day</span><div class="ttl"><span class="cal" style:background={e.color}></span>{e.title}</div></div>
          {/each}
          {#each timed as e, i (e.id)}
            {#if i === nowIdx}<div class="nowline">{hm(now)}</div>{/if}
            {@const start = new Date(e.start)}
            {@const past = Date.parse(e.end) <= now.getTime()}
            {@const live = !past && start.getTime() <= now.getTime()}
            {@const gs = guests(e)}
            <div class="ev" class:past class:live>
              <span class="t">{hm(start)}</span>
              <div>
                <button class="ttl evbtn" onclick={() => toggle(e)} aria-expanded={isOpen(e)}>
                  <span class="cal" style:background={e.color}></span>{e.title}
                </button>
                <div class="meta">
                  {dur(e)}{#if e.joinUrl} · {host(e.joinUrl)}{/if}{#if gs.length} · {gs.length === 1 ? (gs[0].person?.name ?? gs[0].email) : `${gs.length} guests`}{/if}
                  {#if e.joinUrl && !past}<a class="joinbtn sm" href={e.joinUrl} target="_blank" rel="noopener noreferrer">Join</a>{/if}
                </div>
              </div>
              {#if isOpen(e)}
                {@const known = gs.filter((g) => g.person)}
                {@const lastP = known.map((g) => g.person!).filter((p) => p.lastAt).sort((a, b) => b.lastAt! - a.lastAt!)[0]}
                {@const related = tasksWith(known.map((g) => g.person!.name)).slice(0, 4)}
                <div class="prep">
                  <div class="row"><span class="lbl">Who</span><span>
                    {#each gs as g (g.email)}
                      {#if g.person}
                        {@render pchip(g.person.name, g.person.lastAt ? `talked ${ago(g.person.lastAt)}` : "no mail yet")}
                      {:else}
                        <span class="pp"><i>{initials(g.name ?? g.email)}</i>{g.name ?? g.email}</span>
                        <PersonChip addr={{ name: g.name ?? "", email: g.email }} known={added} boards={[...boards.values()]} {onAdded} />
                      {/if}
                    {:else}
                      <span class="pline">Just you.</span>
                    {/each}
                  </span></div>
                  {#if known.length}
                    {@const bs = [...new Map(known.flatMap((g) => g.person!.boards).map((b) => [b.id, b])).values()]}
                    {#if bs.length}<div class="row"><span class="lbl">Boards</span><span>{#each bs as b (b.id)}{@render boardChip(b.id)} {/each}</span></div>{/if}
                  {/if}
                  {#if lastP}
                    <div class="row"><span class="lbl">Last mail</span><span class="pline">{lastP.direction === "out" ? "You: " : ""}"{lastP.lastSubject || "(no subject)"}" · {new Date(lastP.lastAt!).toLocaleDateString([], { month: "short", day: "numeric" })}</span></div>
                  {/if}
                  {#if related.length}
                    <div class="row"><span class="lbl">Open</span><span class="pline">
                      {#each related as t, j (t.id)}{j ? " · " : ""}{t.title}{#if dueText(t)} <span class="due" class:red={dueRed(t)}>{dueText(t)}</span>{/if}{/each}
                    </span></div>
                  {/if}
                  {#if e.location && !/^https:\/\//.test(e.location)}<div class="row"><span class="lbl">Where</span><span class="pline">{e.location}</span></div>{/if}
                  {#if e.calendars.length > 1}<div class="row"><span class="lbl">On</span><span class="pline">{e.calendars.join(", ")}</span></div>{/if}
                  {#if e.link}<div class="row"><span class="lbl"></span><a class="pline" href={e.link} target="_blank" rel="noopener noreferrer">Open in Google Calendar</a></div>{/if}
                </div>
              {/if}
            </div>
          {/each}
          {#if timed.length && nowIdx === timed.length}<div class="nowline">{hm(now)}</div>{/if}
          {#if !schedule.length}<p class="quiet">Nothing on the calendar today.</p>{/if}
        {/if}
      </section>

      <section class="tcol">
        <h2>Do<small>{openCount} open</small></h2>
        {#if taskErr}<p class="quiet red">{taskErr}</p>{/if}
        {#each groups as g (g.key)}
          <div class="grp" class:red={g.red}>{g.label}</div>
          {#each g.list as t (t.id)}
            <div class="tk" class:done={t.status === "done"}>
              <button class="bul" class:doing={t.status === "doing"} onclick={() => cycle(t)} aria-label="Status: {t.status}. Change"></button>
              <div class="tt">{t.title}
                <div class="sub">
                  {@render boardChip(t.boardId)}
                  {#each t.people.slice(0, 3) as p (p)}<span class="pp"><i>{initials(p)}</i>{p.split(" ")[0]}</span>{/each}
                  {#if t.github?.issue}<a class="gh" href={t.github.url ?? `https://github.com/${t.github.repo}/issues/${t.github.issue}`} target="_blank" rel="noopener noreferrer">#{t.github.issue}</a>{/if}
                </div>
              </div>
              <span class="due" class:red={dueRed(t)}>{dueText(t)}</span>
            </div>
          {/each}
        {:else}
          <p class="quiet">Nothing due. <a href="/tasks">All tasks</a></p>
        {/each}

        <h2>Pull requests · open<small>{d.reviews.length}</small></h2>
        {#each d.reviews as r (r.key)}
          <div class="review">
            <div class="tt">{r.title}
              <div class="sub">
                <span class="gh" title={r.repo}>{r.repo.split("/")[1]} #{r.pr}{r.draft ? " draft" : ""}</span>
                {#if r.ci}<span class="gh" class:ok={r.ci === "passing"} class:bad={r.ci === "failing"}>CI {r.ci}</span>{/if}
                {#if r.review}<span class="gh">{r.review.replace(/_/g, " ").toLowerCase()}</span>{/if}
              </div>
            </div>
            {#if r.session}<a class="tbtn" href={r.session} target="_blank" rel="noopener noreferrer">Session</a>{/if}
            <a class="tbtn dark" href={r.prUrl} target="_blank" rel="noopener noreferrer">Review</a>
          </div>
        {:else}
          <p class="quiet">No open pull requests in the repos your boards track.</p>
        {/each}
      </section>

      <section class="tcol">
        <h2>From people<small>{d.google.mail ? `${d.threads.length} unread` : ""}</small></h2>
        {#if !d.google.connected}
          {@render connect()}
        {:else if !d.google.mail}
          <p class="quiet">{d.persons.length ? "Couldn't reach Gmail just now." : "Add email addresses to People to see their mail here."}</p>
        {:else}
          {#each d.threads as th (th.account + th.id)}
            {@const k = th.account + th.id}
            <div class="th" style:--c={th.color}>
              <span class="udot"></span>
              <div class="m">
                <div class="top">{th.person ?? th.from.name}<span class="tm">{mailTime(th.date)}</span></div>
                <div class="subj">{th.subject || "(no subject)"}</div>
                <div class="snip">{th.snippet}</div>
                <div class="acts2">
                  <a href="/email?open={encodeURIComponent(`${th.account}:${th.id}`)}">Reply</a>
                  <button onclick={() => toTask(th)} disabled={made[k] === "busy" || made[k] === "done"}>
                    {made[k] === "done" ? "✓ Task" : made[k] === "error" ? "Retry → Task" : "→ Task"}
                  </button>
                </div>
              </div>
            </div>
          {:else}
            <p class="quiet">No unread mail from people you track.</p>
          {/each}
        {/if}

        {#if cold.length}
          <h2>Going cold<small>no contact in 21d</small></h2>
          {#each cold as p (p.name)}
            <div class="cold">
              {@render pchip(p.name)}
              <span class="n"><small>{[p.boards.map((b) => b.name).slice(0, 2).join(", "), p.openTasks ? `${p.openTasks} open task${p.openTasks === 1 ? "" : "s"}` : ""].filter(Boolean).join(" · ")}</small></span>
              <span class="ago">{Math.floor((now.getTime() - p.lastAt!) / DAY)}d</span>
            </div>
          {/each}
        {/if}
      </section>
    </div>
  </Shell>
{/if}

<style>
  .tdate { font: 12px var(--mono); color: var(--muted, #8a8a86); }
  .nexttitle { font-weight: 600; font-size: 13px; max-width: 32ch; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .inn { font: 11px var(--mono); background: var(--ink); color: #fff; border-radius: 4px; padding: 2px 7px; white-space: nowrap; }
  .joinbtn { font: 11px var(--mono); background: var(--ink); color: #fff; border-radius: 4px; padding: 2px 8px; text-decoration: none; }
  .joinbtn.sm { margin-left: 6px; padding: 0 6px; }

  .tcols { flex: 1; min-height: 0; display: grid; grid-template-columns: 1.15fr 1fr 1fr; overflow: hidden; }
  .tcol { overflow: auto; padding: 6px 0 30px; min-width: 0; }
  .tcol + .tcol { border-left: 1px solid var(--rule); }
  h2 { display: flex; align-items: baseline; gap: 8px; margin: 0; padding: 12px 18px 6px; font: 10px var(--mono); text-transform: uppercase; letter-spacing: 0.04em; color: #8a8a86; position: sticky; top: 0; background: var(--panel); z-index: 1; }
  h2 small { margin-left: auto; }
  .quiet { margin: 6px 18px; font-size: 13px; color: #8a8a86; }
  .quiet a { color: var(--ink); }
  .red { color: #c4302b; }

  .ev { display: grid; grid-template-columns: 52px 1fr; gap: 10px; padding: 9px 18px; border-bottom: 1px solid var(--rule); }
  .ev .t { font: 11px var(--mono); color: #8a8a86; padding-top: 2px; }
  .ttl { font-weight: 600; display: flex; gap: 6px; align-items: center; }
  .evbtn { background: none; border: 0; padding: 0; font: inherit; font-weight: 600; color: inherit; cursor: pointer; text-align: left; }
  .evbtn:hover { text-decoration: underline; }
  .cal { width: 7px; height: 7px; border-radius: 2px; flex: none; }
  .meta { font-size: 12px; color: #8a8a86; }
  .ev.past { opacity: 0.45; }
  .ev.live { background: #fffbe6; }
  .ev.allday { padding: 6px 18px; }
  .nowline { display: flex; align-items: center; gap: 8px; padding: 0 18px; font: 10px var(--mono); color: #c4302b; }
  .nowline::after { content: ""; flex: 1; height: 1px; background: #c4302b; }
  .prep { grid-column: 2; margin-top: 2px; padding: 10px 12px; background: #fff; border: 1px solid var(--rule); border-radius: 6px; font-size: 12.5px; }
  .prep .row { display: flex; gap: 8px; align-items: baseline; padding: 3px 0; }
  .prep .row .lbl { width: 70px; flex: none; }
  .pline { color: #444; }
  .pp { display: inline-flex; align-items: center; gap: 5px; font: 11px var(--mono); border: 1px solid var(--rule); border-radius: 999px; padding: 1px 8px 1px 3px; margin: 0 4px 3px 0; background: #fff; }
  .pp i { width: 16px; height: 16px; border-radius: 50%; background: #e9e5dc; font: 9px var(--mono); font-style: normal; display: grid; place-items: center; }
  .pp .w { color: #8a8a86; }
  .bchip { font: 11px var(--mono); border-radius: 4px; padding: 1px 6px; background: #f0f0ec; text-decoration: none; white-space: nowrap; color: inherit; }
  .bchip b { display: inline-block; width: 7px; height: 7px; border-radius: 2px; margin-right: 4px; }

  .grp { padding: 10px 18px 2px; font: 10px var(--mono); text-transform: uppercase; color: #8a8a86; }
  .grp.red { color: #c4302b; }
  .tk { display: flex; gap: 10px; align-items: flex-start; padding: 7px 18px; border-bottom: 1px solid var(--rule); }
  .tk:hover, .ev:hover, .th:hover { background: #f2f2ee; }
  .bul { width: 13px; height: 13px; border-radius: 50%; border: 1.5px solid var(--ink); flex: none; margin-top: 3px; padding: 0; background: none; cursor: pointer; }
  .bul.doing { background: linear-gradient(90deg, var(--ink) 50%, transparent 50%); }
  .tk.done .bul { background: var(--ink); }
  .tk.done .tt { text-decoration: line-through; color: #8a8a86; }
  .tt { flex: 1; min-width: 0; }
  .sub { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; margin-top: 3px; font-size: 12px; color: #8a8a86; }
  .sub .pp { margin: 0; }
  .due { font: 11px var(--mono); color: #8a8a86; flex: none; padding-top: 2px; }
  .due.red { color: #c4302b; }
  .gh { font: 10px var(--mono); border: 1px solid var(--rule); border-radius: 4px; padding: 0 5px; background: #fff; color: var(--ink); text-decoration: none; }
  .gh.ok { border-color: #9bd14f; background: #f1fadf; }
  .gh.bad { border-color: #f0a8a4; background: #fdecea; color: #c4302b; }
  .review { display: flex; gap: 8px; align-items: center; padding: 8px 18px; border-bottom: 1px solid var(--rule); font-size: 13px; }
  .tbtn { font: 11px var(--mono); border: 1px solid var(--ink); border-radius: 4px; padding: 2px 8px; color: var(--ink); text-decoration: none; white-space: nowrap; }
  .tbtn.dark { background: var(--ink); color: #fff; }

  .th { display: flex; gap: 8px; padding: 9px 18px 9px 15px; border-bottom: 1px solid var(--rule); border-left: 3px solid var(--c); }
  .udot { width: 6px; height: 6px; border-radius: 50%; background: #2f6fdf; margin-top: 6px; flex: none; }
  .m { flex: 1; min-width: 0; }
  .top { display: flex; gap: 6px; align-items: center; font-size: 13px; font-weight: 700; }
  .tm { margin-left: auto; font: 10px var(--mono); color: #8a8a86; font-weight: 400; }
  .subj { font-size: 13px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .snip { font-size: 12px; color: #8a8a86; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .acts2 { display: flex; gap: 6px; margin-top: 5px; }
  .acts2 a, .acts2 button { font: 10px var(--mono); color: #8a8a86; border: 1px solid var(--rule); border-radius: 4px; padding: 0 6px; background: #fff; text-decoration: none; cursor: pointer; }
  .acts2 a:hover, .acts2 button:hover:not(:disabled) { color: var(--ink); border-color: var(--ink); }
  .cold { display: flex; gap: 10px; align-items: center; padding: 7px 18px; border-bottom: 1px solid var(--rule); font-size: 13px; }
  .cold .n { flex: 1; min-width: 0; }
  .cold small { color: #8a8a86; font-size: 12px; }
  .ago { font: 11px var(--mono); color: #c4302b; }

  @media (max-width: 720px) {
    .tcols { display: block; overflow: auto; }
    .tcol { overflow: visible; padding-bottom: 12px; }
    .tcol + .tcol { border-left: 0; border-top: 1px solid var(--ink); }
    .nexttitle { max-width: 14ch; }
    .tdate { display: none; }
  }
</style>
