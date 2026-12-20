<script lang="ts">
  import { onMount, tick } from "svelte";
  import { invalidateAll } from "$app/navigation";
  import Shell from "#lib/components/Shell.svelte";
  import Unavailable from "#lib/components/Unavailable.svelte";
  import { send } from "#lib/components/api";
  import type { CalEvent, CalendarInfo } from "#lib/google/calendar";
  import type { PageProps } from "./$types";

  let { data }: PageProps = $props();

  type CalTask = { id: string; title: string; status: string; due: string | null; hardDue: string | null; boardId: string | null; google: boolean };
  type Item = { kind: "event"; ev: CalEvent } | { kind: "task"; t: CalTask; hard: boolean };

  const HOUR = 44;
  const DAY = 86_400_000;
  const RED = "#c4302b";

  // ---- dates (local time) ----
  const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
  const monday = (d: Date) => addDays(midnight(d), -((d.getDay() + 6) % 7));
  const parseYmd = (s: string) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
  const hm = (d: Date) => d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const pad = (n: number) => String(n).padStart(2, "0");

  let view = $state<"week" | "month">("week");
  // Phones show three days from the anchor instead of a Monday-to-Sunday week.
  let narrow = $state(false);
  let showCals = $state(false);
  const span = $derived(narrow ? 3 : 7);
  let anchor = $state(midnight(new Date()));
  let now = $state(new Date());

  const range = $derived.by(() => {
    if (view === "week") { const from = narrow ? anchor : monday(anchor); return { from, to: addDays(from, span), days: Array.from({ length: span }, (_, i) => addDays(from, i)) }; }
    const from = monday(new Date(anchor.getFullYear(), anchor.getMonth(), 1));
    return { from, to: addDays(from, 42), days: Array.from({ length: 42 }, (_, i) => addDays(from, i)) };
  });
  const title = $derived.by(() => {
    if (view === "month") return anchor.toLocaleDateString([], { month: "long", year: "numeric" });
    const a = range.from, b = addDays(range.to, -1);
    const left = a.toLocaleDateString([], { month: "short", day: "numeric" });
    const right = b.toLocaleDateString([], a.getMonth() === b.getMonth() ? { day: "numeric" } : { month: "short", day: "numeric" });
    return `${left} – ${right}, ${b.getFullYear()}`;
  });
  const step = (n: number) => (anchor = view === "week" ? addDays(anchor, span * n) : new Date(anchor.getFullYear(), anchor.getMonth() + n, 1));

  // ---- events ----
  let cal = $state<{ calendars: CalendarInfo[]; events: CalEvent[]; errors: string[] }>({ calendars: [], events: [], errors: [] });
  let loading = $state(false);
  let hidden = $state<string[]>([]);
  let seq = 0;

  async function loadEvents() {
    if (data.unavailable || !data.accounts.length) return;
    const my = ++seq;
    loading = true;
    try {
      const r = (await send("GET", `/api/calendar/events?from=${range.from.toISOString()}&to=${range.to.toISOString()}`)) as typeof cal;
      if (my === seq) cal = { calendars: r.calendars, events: r.events, errors: r.errors };
    } catch (e) {
      if (my === seq) cal = { calendars: cal.calendars, events: [], errors: [(e as Error).message] };
    } finally {
      if (my === seq) loading = false;
    }
  }
  $effect(() => {
    void range.from;
    loadEvents();
  });

  const calByKey = $derived(new Map(cal.calendars.map((c) => [c.key, c])));
  // Shared calendars (holidays) appear once per account; list them once and toggle them together.
  const legend = $derived.by(() => {
    const m = new Map<string, { name: string; color: string; email: string; keys: string[] }>();
    for (const c of cal.calendars) {
      const k = c.name === c.email ? c.key : c.name;
      const g = m.get(k);
      if (g) g.keys.push(c.key);
      else m.set(k, { name: c.name, color: c.color, email: c.email, keys: [c.key] });
    }
    return [...m.values()];
  });
  const colorOf = (ev: CalEvent) => calByKey.get(ev.calendarKey)?.color ?? "#9bc7ff";
  const shown = $derived(cal.events.filter((e) => !hidden.includes(e.calendarKey)));

  /** Days (YYYY-MM-DD) an event touches. All-day ends are exclusive. */
  function daysOf(ev: CalEvent): string[] {
    const out: string[] = [];
    if (ev.allDay) {
      for (let d = parseYmd(ev.start); ymd(d) < ev.end || !out.length; d = addDays(d, 1)) { out.push(ymd(d)); if (out.length > 62) break; }
      return out;
    }
    const s = new Date(ev.start), e = new Date(Math.max(Date.parse(ev.end) - 1, Date.parse(ev.start)));
    for (let d = midnight(s); d <= e; d = addDays(d, 1)) { out.push(ymd(d)); if (out.length > 62) break; }
    return out;
  }

  // ---- tasks (synced Google Tasks are these same records) ----
  const tasks = $derived((data.unavailable ? [] : data.tasks) as CalTask[]);
  const tasksByDay = $derived.by(() => {
    const m = new Map<string, Item[]>();
    const add = (day: string, it: Item) => { const l = m.get(day); if (l) l.push(it); else m.set(day, [it]); };
    for (const t of tasks) {
      if (t.hardDue) add(t.hardDue, { kind: "task", t, hard: true });
      if (t.due && t.due !== t.hardDue) add(t.due, { kind: "task", t, hard: false });
    }
    return m;
  });

  /** All-day row (week) or the whole cell (month): tasks, all-day events, then timed ones. */
  const itemsByDay = $derived.by(() => {
    const m = new Map<string, Item[]>();
    for (const ev of shown) for (const d of daysOf(ev)) { const l = m.get(d); if (l) l.push({ kind: "event", ev }); else m.set(d, [{ kind: "event", ev }]); }
    for (const l of m.values()) l.sort((a, b) => {
      const x = a.kind === "event" ? a.ev : null, y = b.kind === "event" ? b.ev : null;
      return Number(!!y?.allDay) - Number(!!x?.allDay) || (x && y ? Date.parse(x.start) - Date.parse(y.start) : 0);
    });
    return m;
  });
  const dayItems = (d: Date, allDayOnly: boolean): Item[] => {
    const evs = (itemsByDay.get(ymd(d)) ?? []).filter((i) => !allDayOnly || (i.kind === "event" && i.ev.allDay));
    return [...(tasksByDay.get(ymd(d)) ?? []), ...evs];
  };

  type Placed = { ev: CalEvent; top: number; height: number; left: number; width: number };
  /** Timed events of one day, side by side where they overlap. */
  function layoutDay(day: Date): Placed[] {
    const d0 = day.getTime(), d1 = addDays(day, 1).getTime();
    const xs = shown.filter((e) => !e.allDay)
      .map((ev) => { const s = Date.parse(ev.start); return { ev, s: Math.max(s, d0), e: Math.min(Math.max(Date.parse(ev.end), s + 15 * 60_000), d1) }; })
      .filter((x) => x.s < d1 && x.e > d0)
      .sort((a, b) => a.s - b.s || b.e - a.e);
    const out: Placed[] = [];
    let cluster: { x: (typeof xs)[number]; lane: number }[] = [];
    let lanes: number[] = [];
    let end = -Infinity;
    const flush = () => {
      for (const { x, lane } of cluster) out.push({
        ev: x.ev, top: ((x.s - d0) / 3_600_000) * HOUR, height: Math.max(18, ((x.e - x.s) / 3_600_000) * HOUR - 2),
        left: lane / lanes.length, width: 1 / lanes.length,
      });
      cluster = []; lanes = []; end = -Infinity;
    };
    for (const x of xs) {
      if (x.s >= end) flush();
      let lane = lanes.findIndex((le) => le <= x.s);
      if (lane < 0) { lane = lanes.length; lanes.push(x.e); } else lanes[lane] = x.e;
      cluster.push({ x, lane });
      end = Math.max(end, x.e);
    }
    flush();
    return out;
  }

  // ---- details ----
  let selected = $state<Item | null>(null);
  const plain = (html: string) => new DOMParser().parseFromString(html.replace(/<br\s*\/?>/gi, "\n").replace(/<\/p>/gi, "\n"), "text/html").body.textContent?.trim() ?? "";
  function whenText(ev: CalEvent): string {
    if (ev.allDay) {
      const a = parseYmd(ev.start), b = addDays(parseYmd(ev.end), -1);
      const f = (d: Date) => d.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });
      return ymd(a) >= ymd(b) ? f(a) : `${f(a)} – ${f(b)}`;
    }
    const s = new Date(ev.start), e = new Date(ev.end);
    return `${s.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" })} · ${hm(s)} – ${hm(e)}`;
  }
  const RSVP: Record<string, string> = { accepted: "yes", declined: "no", tentative: "maybe", needsAction: "—" };

  // ---- quick add ----
  const writable = $derived(cal.calendars.filter((c) => c.canWrite));
  let draft = $state<{ title: string; date: string; from: string; to: string; allDay: boolean; cal: string } | null>(null);
  let addError = $state("");
  let adding = $state(false);

  function openAdd(day: Date, minutes = 9 * 60) {
    const m = Math.min(minutes, 23 * 60);
    const first = writable.find((c) => c.primary) ?? writable[0];
    const e = Math.min(m + 60, 23 * 60 + 59);
    const t = (x: number) => `${pad(Math.floor(x / 60))}:${pad(x % 60)}`;
    draft = { title: "", date: ymd(day), from: t(m), to: t(e), allDay: false, cal: draft?.cal ?? first?.key ?? "" };
    addError = "";
    selected = null;
  }
  async function addEvent(e: Event) {
    e.preventDefault();
    const d = draft;
    const c = d && calByKey.get(d.cal);
    if (!d || !c || !d.title.trim()) return;
    adding = true;
    addError = "";
    try {
      await send("POST", "/api/calendar/events", d.allDay
        ? { googleAccountId: c.googleAccountId, calendarId: c.id, title: d.title, allDay: true, start: d.date, end: d.date }
        : { googleAccountId: c.googleAccountId, calendarId: c.id, title: d.title, allDay: false,
            start: new Date(`${d.date}T${d.from}`).toISOString(), end: new Date(`${d.date}T${d.to}`).toISOString() });
      draft = null;
      await loadEvents();
    } catch (err) {
      addError = (err as Error).message;
    } finally {
      adding = false;
    }
  }

  function clickGrid(day: Date, e: MouseEvent) {
    if (e.target !== e.currentTarget || !writable.length) return;
    const y = e.offsetY;
    openAdd(day, Math.floor((y / HOUR) * 2) * 30);
  }

  let syncing = $state(false);
  async function sync() {
    syncing = true;
    try { await invalidateAll(); await loadEvents(); } finally { syncing = false; }
  }

  let scroller = $state<HTMLDivElement | null>(null);
  onMount(() => {
    const mq = matchMedia("(max-width: 720px)");
    const fit = () => (narrow = mq.matches);
    fit();
    mq.addEventListener("change", fit);
    const t = setInterval(() => (now = new Date()), 60_000);
    tick().then(() => scroller?.scrollTo({ top: HOUR * 7.5 }));
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { selected = null; draft = null; } };
    window.addEventListener("keydown", key);
    return () => { clearInterval(t); window.removeEventListener("keydown", key); };
  });
  const today = $derived(ymd(now));
</script>

<svelte:head><title>Calendar</title></svelte:head>

{#snippet chip(it: Item)}
  {#if it.kind === "task"}
    <button class="chip task" class:hard={it.hard} class:done={it.t.status === "done"} onclick={() => { selected = it; draft = null; }}>
      <span class="box">{it.t.status === "done" ? "✓" : "○"}</span>{it.t.title}
    </button>
  {:else}
    <button class="chip" style:--c={colorOf(it.ev)} class:allday={it.ev.allDay} onclick={() => { selected = it; draft = null; }}>
      {#if !it.ev.allDay}<span class="t">{hm(new Date(it.ev.start))}</span>{/if}{it.ev.title}
    </button>
  {/if}
{/snippet}

{#if data.unavailable}
  <Unavailable />
{:else}
  <Shell>
    <header class="pagehead calhead">
      <h1>Calendar</h1>
      <span class="range">{title}</span>
      <div class="hdr-tools caltools">
        {#if loading}<span class="lbl">loading</span>{/if}
        <button class="btn" onclick={() => step(-1)} aria-label="Previous">‹</button>
        <button class="btn" onclick={() => (anchor = midnight(new Date()))}>Today</button>
        <button class="btn" onclick={() => step(1)} aria-label="Next">›</button>
        <div class="seg">
          <button class:on={view === "week"} onclick={() => (view = "week")}>Week</button>
          <button class:on={view === "month"} onclick={() => (view = "month")}>Month</button>
        </div>
        {#if data.accounts.length}
          <button class="btn calbtn" class:on={showCals} aria-expanded={showCals} onclick={() => (showCals = !showCals)} title="Calendars">Cals</button>
          <button class="btn" disabled={syncing} onclick={sync} title="Sync">{narrow ? "⟳" : syncing ? "Syncing" : "Sync"}</button>
          <button class="btn dark" disabled={!writable.length} title="New event" onclick={() => openAdd(view === "week" && ymd(range.from) <= today && today < ymd(range.to) ? new Date() : range.from, 9 * 60)}>{narrow ? "+" : "+ Event"}</button>
        {/if}
      </div>
    </header>

    {#if !data.configured}
      <div class="bar">Google isn't configured: set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and SECRETS_KEY.</div>
    {:else if !data.accounts.length}
      <div class="bar">No Google account connected. <a href="/api/google/connect">Connect Google</a></div>
    {:else}
      <div class="bar legend" class:open={showCals}>
        {#each legend as c (c.keys[0])}
          {@const off = c.keys.every((k) => hidden.includes(k))}
          <button class="cal" class:off title={c.email}
            onclick={() => (hidden = off ? hidden.filter((k) => !c.keys.includes(k)) : [...new Set([...hidden, ...c.keys])])}>
            <i style:background={c.color}></i>{c.name}
          </button>
        {/each}
        {#each cal.errors as err, i (i)}<span class="err">{err}</span>{/each}
      </div>
    {/if}

    <div class="pagebody">
      {#if view === "week"}
        <div class="week">
          <div class="row head" style:--n={span}>
            <div class="gutter"></div>
            {#each range.days as d (ymd(d))}
              <div class="dayhead" class:today={ymd(d) === today}>
                <span class="lbl">{d.toLocaleDateString([], { weekday: "short" })}</span><b>{d.getDate()}</b>
              </div>
            {/each}
          </div>
          <div class="row alldays" style:--n={span}>
            <div class="gutter lbl">all day</div>
            {#each range.days as d (ymd(d))}
              <div class="allday">{#each dayItems(d, true) as it, i (i)}{@render chip(it)}{/each}</div>
            {/each}
          </div>
          <div class="scroll" bind:this={scroller}>
            <div class="row grid" style:--n={span} style:height="{HOUR * 24}px">
              <div class="gutter hours">
                {#each Array.from({ length: 23 }, (_, h) => h + 1) as h (h)}
                  <span style:top="{h * HOUR}px">{new Date(2000, 0, 1, h).toLocaleTimeString([], { hour: "numeric" })}</span>
                {/each}
              </div>
              {#each range.days as d (ymd(d))}
                <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
                <div class="col" class:today={ymd(d) === today} onclick={(e) => clickGrid(d, e)}>
                  {#each layoutDay(d) as p (p.ev.calendarKey + p.ev.id)}
                    <button class="ev" style:--c={colorOf(p.ev)} style:top="{p.top}px" style:height="{p.height}px"
                      style:left="calc({p.left * 100}% + 1px)" style:width="calc({p.width * 100}% - 3px)"
                      class:sel={selected?.kind === "event" && selected.ev === p.ev}
                      onclick={() => { selected = { kind: "event", ev: p.ev }; draft = null; }}>
                      <b>{p.ev.title}</b>
                      {#if p.height > 30}<span>{hm(new Date(p.ev.start))} – {hm(new Date(p.ev.end))}</span>{/if}
                    </button>
                  {/each}
                  {#if ymd(d) === today}<div class="now" style:top="{((now.getHours() * 60 + now.getMinutes()) / 60) * HOUR}px"></div>{/if}
                </div>
              {/each}
            </div>
          </div>
        </div>
      {:else}
        <div class="month">
          {#each range.days.slice(0, 7) as d (ymd(d))}<div class="lbl wd">{d.toLocaleDateString([], { weekday: "short" })}</div>{/each}
          {#each range.days as d (ymd(d))}
            {@const items = dayItems(d, false)}
            <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
            <div class="cell" class:other={d.getMonth() !== anchor.getMonth()} class:today={ymd(d) === today}
              onclick={(e) => { if (e.target === e.currentTarget && writable.length) openAdd(d); }}>
              <button class="num" onclick={() => { anchor = d; view = "week"; }}>{d.getDate()}</button>
              {#each items.slice(0, 4) as it, i (i)}{@render chip(it)}{/each}
              {#if items.length > 4}<button class="more" onclick={() => { anchor = d; view = "week"; }}>+{items.length - 4}</button>{/if}
            </div>
          {/each}
        </div>
      {/if}

      {#if draft}
        <form class="side" onsubmit={addEvent}>
          <div class="sidehead"><span class="lbl">New event</span><button type="button" class="x" onclick={() => (draft = null)} aria-label="Close">×</button></div>
          <!-- svelte-ignore a11y_autofocus -->
          <input class="big" placeholder="Title" bind:value={draft.title} autofocus maxlength={500} />
          <label><span class="lbl">Date</span><input type="date" bind:value={draft.date} required /></label>
          <label class="check"><input type="checkbox" bind:checked={draft.allDay} /> All day</label>
          {#if !draft.allDay}
            <div class="two">
              <label><span class="lbl">From</span><input type="time" bind:value={draft.from} required /></label>
              <label><span class="lbl">To</span><input type="time" bind:value={draft.to} required /></label>
            </div>
          {/if}
          <label><span class="lbl">Calendar</span>
            <select bind:value={draft.cal}>
              {#each data.accounts as a (a.id)}
                <optgroup label={a.email}>
                  {#each writable.filter((c) => c.googleAccountId === a.id) as c (c.key)}<option value={c.key}>{c.name}</option>{/each}
                </optgroup>
              {/each}
            </select>
          </label>
          {#if addError}<p class="err">{addError}</p>{/if}
          <button class="btn dark" disabled={adding || !draft.title.trim()}>{adding ? "Adding" : "Add"}</button>
        </form>
      {:else if selected?.kind === "event"}
        {@const ev = selected.ev}
        {@const c = calByKey.get(ev.calendarKey)}
        <aside class="side">
          <div class="sidehead"><span class="lbl"><i class="sw" style:background={colorOf(ev)}></i>{c?.name}{c && c.name !== c.email ? ` · ${c.email}` : ""}</span>
            <button class="x" onclick={() => (selected = null)} aria-label="Close">×</button></div>
          <h2>{ev.title}</h2>
          <p class="when">{whenText(ev)}</p>
          {#if ev.location}<p><span class="lbl">Where</span><br />{ev.location}</p>{/if}
          <div class="links">
            {#if ev.joinUrl}<a class="btn dark" href={ev.joinUrl} target="_blank" rel="noopener noreferrer">Join</a>{/if}
            {#if ev.link}<a class="btn" href={ev.link} target="_blank" rel="noopener noreferrer">Open in Google</a>{/if}
          </div>
          {#if ev.organizer}<p><span class="lbl">Organizer</span><br />{ev.organizer}</p>{/if}
          {#if ev.attendees.length}
            <div class="lbl">Guests · {ev.attendees.length}</div>
            <ul class="guests">
              {#each ev.attendees as a (a.email)}
                <li class:no={a.status === "declined"}><span>{a.name ?? a.email}{a.organizer ? " ·org" : ""}</span><span class="lbl">{RSVP[a.status ?? ""] ?? ""}</span></li>
              {/each}
            </ul>
          {/if}
          {#if ev.description}<p class="desc">{plain(ev.description)}</p>{/if}
        </aside>
      {:else if selected?.kind === "task"}
        {@const t = selected.t}
        <aside class="side">
          <div class="sidehead"><span class="lbl">Task{t.google ? " · google" : ""}</span><button class="x" onclick={() => (selected = null)} aria-label="Close">×</button></div>
          <h2 class:struck={t.status === "done"}>{t.title}</h2>
          <p class="lbl">{t.status}</p>
          {#if t.due}<p><span class="lbl">Due</span><br />{parseYmd(t.due).toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" })}</p>{/if}
          {#if t.hardDue}<p class="hardtxt"><span class="lbl">Hard stop</span><br />{parseYmd(t.hardDue).toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" })}</p>{/if}
          <div class="links"><a class="btn" href={t.boardId ? `/b/${encodeURIComponent(t.boardId)}` : "/tasks"}>{t.boardId ? "Open board" : "Open tasks"}</a></div>
        </aside>
      {/if}
    </div>
  </Shell>
{/if}

<style>
  .range { font-size: 14px; color: #555; }
  .seg { display: flex; border: 1px solid var(--ink); border-radius: 6px; overflow: hidden; }
  .seg button { font: 12px var(--mono); background: none; border: 0; padding: 5px 10px; cursor: pointer; color: var(--ink); }
  .seg button.on { background: var(--ink); color: #fff; }
  .btn:disabled { opacity: 0.4; cursor: default; }

  .bar { display: flex; flex-wrap: wrap; gap: 6px 12px; align-items: center; padding: 7px 20px; border-bottom: 1px solid var(--rule); font-size: 13px; flex: none; }
  .bar a { color: var(--ink); font-weight: 600; }
  .cal { display: inline-flex; align-items: center; gap: 6px; background: none; border: 0; padding: 0; font: 12px var(--ui); cursor: pointer; color: var(--ink); }
  .cal i { width: 9px; height: 9px; border-radius: 2px; }
  .cal.off { opacity: 0.35; text-decoration: line-through; }
  .err { color: #c4302b; font-size: 12px; }

  .pagebody { display: flex; flex-direction: column; }
  .week { display: flex; flex-direction: column; flex: 1; min-height: 0; }
  .row { display: grid; grid-template-columns: 56px repeat(var(--n, 7), minmax(0, 1fr)); }
  .calbtn { display: none; }
  .head { border-bottom: 1px solid var(--rule); }
  .gutter { font-size: 10px; }
  .dayhead { padding: 6px 8px; display: flex; gap: 6px; align-items: baseline; border-left: 1px solid var(--rule); }
  .dayhead b { font-size: 15px; }
  .dayhead.today b { background: #c4302b; color: #fff; border-radius: 4px; padding: 0 5px; }
  .alldays { border-bottom: 1px solid var(--ink); }
  .alldays .gutter { padding: 6px 6px 0 0; text-align: right; }
  .allday { border-left: 1px solid var(--rule); padding: 3px; display: flex; flex-direction: column; gap: 2px; min-height: 26px; max-height: 110px; overflow: auto; }
  .scroll { flex: 1; overflow: auto; }
  .grid { position: relative; }
  .hours { position: relative; }
  .hours span { position: absolute; right: 6px; transform: translateY(-50%); font: 10px var(--mono); color: #888; }
  .col { position: relative; border-left: 1px solid var(--rule);
    background: repeating-linear-gradient(to bottom, transparent 0, transparent 43px, #ececea 43px, #ececea 44px); }
  .col.today { background-color: #fffdf6; }
  .now { position: absolute; left: 0; right: 0; height: 2px; background: #c4302b; pointer-events: none; z-index: 2; }
  .now::before { content: ""; position: absolute; left: -4px; top: -3px; width: 8px; height: 8px; border-radius: 50%; background: #c4302b; }
  .ev { position: absolute; overflow: hidden; text-align: left; border: 0; border-left: 3px solid var(--c); border-radius: 4px;
    background: color-mix(in srgb, var(--c) 22%, #fff); padding: 2px 5px; font: 11px/1.25 var(--ui); color: var(--ink); cursor: pointer;
    display: flex; flex-direction: column; }
  .ev b { font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .ev span { font: 10px var(--mono); color: #555; }
  .ev:hover, .ev.sel { background: color-mix(in srgb, var(--c) 40%, #fff); z-index: 1; }

  .chip { display: block; width: 100%; text-align: left; border: 0; border-left: 3px solid var(--c, var(--ink)); border-radius: 3px; padding: 1px 5px;
    background: color-mix(in srgb, var(--c, #888) 14%, #fff); font: 11px/1.4 var(--ui); color: var(--ink); cursor: pointer;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .chip.allday { background: color-mix(in srgb, var(--c) 45%, #fff); }
  .chip .t { font: 10px var(--mono); color: #666; margin-right: 4px; }
  .chip.task { background: none; border-left-color: var(--ink); }
  .chip.task.hard { color: #c4302b; border-left-color: #c4302b; font-weight: 600; }
  .chip.task.done { color: #999; text-decoration: line-through; border-left-color: #ccc; }
  .chip .box { font: 10px var(--mono); margin-right: 4px; }

  .month { display: grid; grid-template-columns: repeat(7, 1fr); grid-template-rows: auto repeat(6, 1fr); flex: 1; min-height: 560px; }
  .wd { padding: 6px 8px; border-bottom: 1px solid var(--ink); }
  .cell { border-right: 1px solid var(--rule); border-bottom: 1px solid var(--rule); padding: 3px; display: flex; flex-direction: column; gap: 2px; min-width: 0; overflow: hidden; }
  .cell.other { background: #f3f3f0; }
  .cell.other .num { color: #aaa; }
  .num { align-self: flex-start; background: none; border: 0; padding: 1px 4px; font: 12px var(--mono); cursor: pointer; color: var(--ink); border-radius: 4px; }
  .cell.today .num { background: #c4302b; color: #fff; }
  .more { background: none; border: 0; text-align: left; font: 10px var(--mono); color: #888; cursor: pointer; padding: 0 5px; }

  .side { position: absolute; top: 0; right: 0; bottom: 0; width: 320px; background: var(--panel); border-left: 1px solid var(--ink); padding: 14px 16px;
    overflow: auto; z-index: 5; display: flex; flex-direction: column; gap: 10px; font-size: 13px; }
  .sidehead { display: flex; align-items: center; justify-content: space-between; }
  .sidehead .lbl { display: inline-flex; align-items: center; gap: 6px; }
  .sw { width: 9px; height: 9px; border-radius: 2px; display: inline-block; }
  .x { background: none; border: 0; font-size: 18px; cursor: pointer; color: var(--ink); line-height: 1; }
  .side h2 { margin: 0; font-size: 17px; }
  .side p { margin: 0; }
  .when { font: 12px var(--mono); }
  .links { display: flex; gap: 8px; flex-wrap: wrap; }
  .guests { list-style: none; margin: -4px 0 0; padding: 0; }
  .guests li { display: flex; justify-content: space-between; gap: 8px; padding: 3px 0; border-bottom: 1px solid var(--rule); }
  .guests li.no { color: #999; text-decoration: line-through; }
  .desc { white-space: pre-wrap; color: #444; }
  .struck { text-decoration: line-through; color: #999; }
  .hardtxt { color: #c4302b; }
  .side label { display: flex; flex-direction: column; gap: 3px; }
  .side label.check { flex-direction: row; align-items: center; gap: 6px; }
  .side input, .side select { font: 13px var(--ui); border: 1px solid var(--rule); border-radius: 5px; padding: 5px 7px; background: #fff; color: var(--ink); }
  .side input.big { font-size: 15px; font-weight: 600; border: 0; border-bottom: 1px solid var(--ink); border-radius: 0; padding: 4px 0; background: none; }
  .two { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }

  /* Phones: the week and month grids keep a usable width and scroll sideways; details open as a bottom sheet. */
  @media (max-width: 720px) {
    .seg button { min-height: 38px; }
    .bar { padding: 7px 12px; }
    .cal { min-height: 32px; }
    .calhead { flex-wrap: wrap; row-gap: 8px; }
    .calhead h1 { font-size: 17px; }
    .caltools { width: 100%; margin-left: 0; flex-wrap: nowrap; gap: 6px; }
    .caltools .btn { padding: 0 10px; min-width: 40px; }
    .caltools .seg { margin-left: auto; }
    .calbtn { display: inline-flex; align-items: center; }
    .calbtn.on { background: var(--ink); color: #fff; }
    .legend { display: none; }
    .legend.open { display: flex; }
    .row { grid-template-columns: 40px repeat(var(--n, 7), minmax(0, 1fr)); }
    .dayhead { padding: 6px 4px; }
    .allday { max-height: 72px; }
    .month { min-height: 420px; }
    .month .chip { font-size: 9px; padding: 0 3px; }
    .month .chip .t { display: none; }
    .side { position: fixed; top: auto; left: 0; right: 0; bottom: 0; width: auto; max-height: 75dvh; z-index: 40; border-left: 0; border-top: 1px solid var(--ink);
      box-shadow: 0 -10px 40px #0003; padding-bottom: calc(14px + env(safe-area-inset-bottom)); }
    .side input, .side select { font-size: 16px; }
    .x { min-width: 40px; min-height: 40px; }
  }
</style>
