<script lang="ts">
  import { page } from "$app/state";
  import Shell from "#lib/components/Shell.svelte";
  import { send } from "#lib/components/api";
  import Compose from "#lib/components/email/Compose.svelte";
  import PersonChip from "#lib/components/email/PersonChip.svelte";
  import ThreadView from "#lib/components/email/ThreadView.svelte";
  import { type Row, when } from "#lib/components/email/types";
  import type { Nav } from "#lib/accounts/sheets";
  import type { PageProps } from "./$types";

  let { data }: PageProps = $props();

  const accts = $derived(new Map(data.accounts.map((a) => [a.id, a])));
  const boards = $derived(((page.data.nav as Nav | null)?.boards ?? []).map((b) => ({ id: b.id, name: b.name })));
  let added = $state<[string, string][]>([]);
  const known = $derived(new Map([...data.people.map((p) => [p.email, p.name] as [string, string]), ...added]));

  let filter = $state<"all" | "unread" | "people">("all");
  let acct = $state<string | null>(null);
  let query = $state("");
  let q = $state("");
  let rows = $state<Row[]>([]);
  let tokens = $state<Record<string, string>>({});
  let errors = $state<{ account: string; error: string }[]>([]);
  let loading = $state(false);
  let err = $state("");
  // ?open=<google account id>:<thread id> opens that thread (Today's Reply links here).
  const asked = /^([A-Za-z0-9_-]{1,64}):([A-Za-z0-9_-]{1,64})$/.exec(page.url.searchParams.get("open") ?? "");
  let open = $state<{ account: string; id: string } | null>(asked ? { account: asked[1], id: asked[2] } : null);
  let composing = $state(false);
  let seq = 0;

  // ponytail: first page of each view cached in localStorage, shown at once while a fresh copy loads.
  // Keyed by the connected Google accounts so another sign-in on this browser never sees it.
  const cacheKey = () => `mail:${data.accounts.map((a) => a.id).join(",")}:${filter}:${acct ?? ""}:${q}`;

  async function load(more = false) {
    const my = ++seq;
    loading = true;
    err = "";
    if (!more) {
      try {
        const c = JSON.parse(localStorage.getItem(cacheKey()) ?? "null");
        rows = c?.rows ?? [];
        tokens = c?.tokens ?? {};
      } catch { rows = []; }
    }
    const p = new URLSearchParams({ filter });
    if (acct) p.set("acct", acct);
    if (q) p.set("q", q);
    if (more) p.set("tokens", JSON.stringify(tokens));
    try {
      const r = (await send("GET", `/api/email/threads?${p}`)) as { threads: Row[]; tokens: Record<string, string>; errors: typeof errors };
      if (my !== seq) return;
      const seen = new Set(more ? rows.map((x) => x.account + x.id) : []);
      rows = [...(more ? rows : []), ...r.threads.filter((x) => !seen.has(x.account + x.id))].sort((a, b) => b.date - a.date);
      tokens = r.tokens;
      errors = r.errors;
      if (!more) try { localStorage.setItem(cacheKey(), JSON.stringify({ rows: r.threads, tokens: r.tokens })); } catch { /* full */ }
    } catch (e) {
      if (my === seq) err = (e as Error).message;
    } finally {
      if (my === seq) loading = false;
    }
  }

  $effect(() => {
    void [filter, acct, q];
    if (data.state === "ok") load();
  });

  // Selection: checkboxes on rows, then one action for all of them.
  const keyOf = (r: Row) => `${r.account}:${r.id}`;
  let picked = $state<string[]>([]);
  async function bulk(action: "read" | "unread" | "archive") {
    const keys = new Set(picked);
    const hit = rows.filter((r) => keys.has(keyOf(r)));
    picked = [];
    const res = await Promise.allSettled(hit.map((r) => send("POST", "/api/email/thread", { account: r.account, id: r.id, action })));
    const ok = new Set(hit.filter((_, i) => res[i].status === "fulfilled").map(keyOf));
    rows = action === "archive" ? rows.filter((r) => !ok.has(keyOf(r))) : rows.map((r) => (ok.has(keyOf(r)) ? { ...r, unread: action === "unread" } : r));
    if (ok.size < hit.length) err = `${hit.length - ok.size} couldn't be changed.`;
  }

  const openAcct = $derived(open ? accts.get(open.account) : undefined);
  const hasMore = $derived(Object.keys(tokens).length > 0);
</script>

<svelte:head><title>Email</title></svelte:head>

<Shell focusMobile={!!(open && openAcct)}>
  <header class="pagehead" class:threadOpen={!!(open && openAcct)}>
    <h1>Email{#if loading && rows.length}<span class="spin" title="Refreshing" aria-label="Refreshing"></span>{/if}</h1>
    {#if data.state === "ok"}
      <div class="seg">
        {#each [["all", "All"], ["unread", "Unread"], ["people", "People"]] as const as [k, label] (k)}
          <button class:on={filter === k} onclick={() => (filter = k)}>{label}</button>
        {/each}
      </div>
      {#if data.accounts.length > 1}
        <div class="seg">
          {#each data.accounts as a (a.id)}
            <button class:on={acct === a.id} style:--c={a.color} onclick={() => (acct = acct === a.id ? null : a.id)} title={a.email}>
              <i></i>{a.email.split("@")[0]}
            </button>
          {/each}
        </div>
      {/if}
      <form class="hdr-tools" onsubmit={(e) => { e.preventDefault(); q = query.trim(); }}>
        <input type="search" placeholder="Search mail" bind:value={query} aria-label="Search mail"
          oninput={() => { if (!query.trim() && q) q = ""; }} />
        <button type="button" class="btn dark" onclick={() => { composing = true; open = null; }}>Compose</button>
      </form>
    {/if}
  </header>

  {#if data.state === "unavailable"}
    <p class="note">Accounts aren't ready on this server yet.</p>
  {:else if data.state === "unconfigured"}
    <p class="note">Google needs GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and SECRETS_KEY set on the server.</p>
  {:else if data.state === "none"}
    <p class="note">No Google account connected. <a class="btn" href="/api/google/connect" data-sveltekit-reload>Connect Google</a></p>
  {:else}
    <div class="pagebody mail" class:reading={composing || (open && openAcct)}>
      <div class="list">
        {#each errors as e (e.account)}
          <p class="err">{accts.get(e.account)?.email}: {e.error.slice(0, 160)}</p>
        {/each}
        {#if err}<p class="err">{err}</p>{/if}
        {#if picked.length}
          <div class="bulk">
            <span class="lbl">{picked.length} selected</span>
            <button class="btn" onclick={() => bulk("read")}>Mark read</button>
            <button class="btn" onclick={() => bulk("unread")}>Unread</button>
            <button class="btn" onclick={() => bulk("archive")}>Archive</button>
            <button class="btn" onclick={() => (picked = picked.length === rows.length ? [] : rows.map(keyOf))}>{picked.length === rows.length ? "None" : "All"}</button>
          </div>
        {/if}
        {#each rows as r (r.account + r.id)}
          {@const a = accts.get(r.account)}
          <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
          <div class="row" class:unread={r.unread} class:on={open?.id === r.id && open?.account === r.account}
            style:--c={a?.color} onclick={() => { open = { account: r.account, id: r.id }; composing = false; }}>
            <input type="checkbox" class="pick" aria-label="Select" bind:group={picked} value={keyOf(r)} onclick={(e) => e.stopPropagation()} />
            <span class="dot" aria-label={r.unread ? "Unread" : undefined}></span>
            <div class="main">
              <div class="top">
                <span class="badge" title={a?.email}>{a?.email[0]}</span>
                <span class="who">{r.from.name}{#if r.count > 1}<small>{r.count}</small>{/if}</span>
                {#if known.has(r.from.email)}<PersonChip addr={r.from} {known} {boards} onAdded={() => {}} />{/if}
                <span class="time">{when(r.date)}</span>
              </div>
              <div class="subj">{r.subject || "(no subject)"}</div>
              <div class="snip">{r.snippet}</div>
            </div>
          </div>
        {/each}
        {#if loading && !rows.length}
          <p class="lbl pad">Loading</p>
        {:else if loading}<!-- refreshing: the header spinner shows it -->
        {:else if !rows.length && !err}
          <p class="lbl pad">Nothing here</p>
        {:else if hasMore}
          <button class="btn more" onclick={() => load(true)}>Load more</button>
        {/if}
      </div>
      <section class="pane">
        {#if composing}<button class="back" onclick={() => { open = null; composing = false; }}>‹ Inbox</button>{/if}
        {#if composing}
          <Compose accounts={data.accounts} onClose={(sent) => { composing = false; if (sent) load(); }} />
        {:else if open && openAcct}
          {#key open.account + open.id}
            <ThreadView onBack={() => (open = null)} acct={openAcct} id={open.id} {known} {boards}
              onRead={() => { const o = open; rows = rows.map((x) => (o && x.id === o.id && x.account === o.account ? { ...x, unread: false } : x)); }}
              onArchived={() => { const o = open; rows = rows.filter((x) => !(o && x.id === o.id && x.account === o.account)); open = null; }}
              onAdded={(email, name) => (added = [...added, [email, name]])} />
          {/key}
        {/if}
      </section>
    </div>
  {/if}
</Shell>

<style>
  .spin { display: inline-block; width: 12px; height: 12px; margin-left: 10px; vertical-align: middle;
    border: 2px solid currentColor; border-right-color: transparent; border-radius: 50%; opacity: .45; animation: spin .8s linear infinite; }
  @keyframes spin { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) { .spin { animation-duration: 2.4s; } }
  .seg { display: flex; border: 1px solid var(--rule); border-radius: 6px; overflow: hidden; }
  .seg button { font: 11px var(--mono); border: 0; background: none; padding: 5px 10px; color: #666; display: flex; align-items: center; gap: 5px; }
  .seg button + button { border-left: 1px solid var(--rule); }
  .seg button.on { background: var(--ink); color: #fff; }
  .seg i { width: 7px; height: 7px; border-radius: 2px; background: var(--c); }
  .hdr-tools input { font: 13px var(--ui); border: 1px solid var(--rule); border-radius: 6px; padding: 5px 8px; width: 220px; background: #fff; }
  .note { padding: 16px 20px; margin: 0; font-size: 14px; display: flex; align-items: center; gap: 12px; }
  .mail { display: grid; grid-template-columns: minmax(320px, 420px) 1fr; overflow: hidden; }
  .list { overflow: auto; border-right: 1px solid var(--rule); }
  .pane { min-width: 0; min-height: 0; overflow: hidden; }
  .row { display: flex; gap: 8px; padding: 9px 14px 9px 8px; border-bottom: 1px solid var(--rule); border-left: 3px solid var(--c); cursor: pointer; }
  .row:hover { background: #f1f1ed; }
  .row.on { background: #e9e9e4; }
  .pick { margin: 2px 0 0; flex: none; accent-color: var(--ink); }
  .bulk { position: sticky; top: 0; z-index: 1; display: flex; flex-wrap: wrap; gap: 6px; align-items: center; padding: 8px 10px; background: var(--panel); border-bottom: 1px solid var(--rule); }
  .bulk .lbl { margin-right: auto; }
  .dot { width: 6px; height: 6px; border-radius: 50%; margin-top: 6px; flex: none; }
  .unread .dot { background: #2f6fdf; }
  .main { min-width: 0; flex: 1; }
  .top { display: flex; align-items: center; gap: 6px; font-size: 13px; }
  .badge { font: 9px var(--mono); text-transform: uppercase; color: #fff; background: var(--c); border-radius: 3px; width: 14px; height: 14px; display: grid; place-items: center; flex: none; }
  .who { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
  .who small { font: 10px var(--mono); color: #888; margin-left: 4px; }
  .unread .who, .unread .subj { font-weight: 700; }
  .time { margin-left: auto; font: 10px var(--mono); color: #888; flex: none; }
  .subj, .snip { font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .snip { color: #888; font-size: 12px; }
  .more { display: block; margin: 12px auto; }
  .pad { padding: 12px 14px; margin: 0; }
  .err { color: #c4302b; font-size: 12px; padding: 6px 14px; margin: 0; }
  .back { display: none; }

  /* Phones: the list and the open thread take turns. */
  @media (max-width: 720px) {
    .pagehead.threadOpen { display: none; }
    .seg button { min-height: 36px; }
    .hdr-tools { flex: 1 1 100%; }
    .hdr-tools input { flex: 1; width: auto; min-width: 0; font-size: 16px; }
    .mail { grid-template-columns: minmax(0, 1fr); }
    .list { border-right: 0; }
    .row { padding-top: 12px; padding-bottom: 12px; }
    .mail:not(.reading) .pane, .mail.reading .list { display: none; }
    .pane { display: flex; flex-direction: column; }
    .pane > :global(*:not(.back)) { flex: 1; min-height: 0; }
    .back { display: block; flex: none; min-height: 44px; padding: 0 14px; text-align: left; background: none; border: 0; border-bottom: 1px solid var(--rule); font: 600 13px var(--ui); color: var(--ink); cursor: pointer; }
  }
</style>
