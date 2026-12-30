<script lang="ts">
  import { send } from './api';
  import type { FeedInfo } from '#lib/accounts/feeds';
  // Data feeds for one table: what is connected, and a form to add another.
  let { table, tableName, columns, issues, changed, close }: { table: string; tableName: string; columns: { id: string; label: string; feed: boolean }[];
    issues: boolean; changed: () => Promise<unknown> | void; close: () => void } = $props();
  type Source = { id: string; label: string; keyHint: string; fields: { id: string; label: string }[]; secret: string | null; rows: boolean };
  let feeds = $state<FeedInfo[]>(), sources = $state<Source[]>([]), error = $state(''), busy = $state(false);
  // "rows" is GitHub issues becoming tasks; otherwise a source id filling a column.
  let pick = $state('prices'), field = $state('price'), key = $state('name'), label = $state(''), market = $state('crypto'), repo = $state(''), secret = $state('');
  const src = $derived(sources.find((s) => s.id === pick));
  const post = (body: unknown) => send('POST', '/api/tables-draft/feeds', body);
  async function load() {
    const r = (await post({ list: table })) as { feeds: FeedInfo[]; sources: Source[] };
    feeds = r.feeds; sources = r.sources;
  }
  $effect(() => { void load().catch((e) => (error = (e as Error).message)); });
  function choose(value: string) {
    pick = value; error = ''; label = ''; repo = value === 'rows' ? 'signalor/signalor' : '';
    field = sources.find((s) => s.id === value)?.fields[0].id ?? '';
  }
  async function run(body: unknown) {
    busy = true; error = '';
    try { await post(body); await load(); await changed(); return true; }
    catch (e) { error = (e as Error).message; return false; }
    finally { busy = false; }
  }
  async function add(e: SubmitEvent) {
    e.preventDefault();
    const add = pick === 'rows' ? { kind: 'rows', source: 'github', table, repo }
      : { kind: 'column', source: pick, table, field, key, label: label.trim() || src?.fields.find((f) => f.id === field)?.label,
          ...(pick === 'prices' ? { market } : {}), ...(pick === 'github' && repo ? { repo } : {}), ...(secret ? { secret } : {}) };
    if (await run({ add })) { label = ''; secret = ''; }
  }
  const when = (iso: string | null) => (iso ? `updated ${new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : 'not updated yet');
</script>

<section class="feeds" aria-label="Data feeds">
  <header><b>Data feeds: {tableName}</b><button class="btn" onclick={close}>Close</button></header>
  {#each feeds ?? [] as f (f.id)}
    <div class="feed">
      <span class="name">{f.label}<small class="lbl">{when(f.syncedAt)}</small>{#if f.error}<small class="error" role="alert">{f.error}</small>{/if}</span>
      <button class="btn" disabled={busy} onclick={() => run({ refresh: f.id })}>Refresh</button>
      <button class="btn" disabled={busy} aria-label={`Remove ${f.label}`} onclick={() => run({ remove: f.id })}>Remove</button>
    </div>
  {:else}<p>{feeds ? 'No feeds on this table.' : 'Loading feeds'}</p>{/each}
  <form onsubmit={add}>
    <label>Feed<select value={pick} onchange={(e) => choose(e.currentTarget.value)}>
      {#if issues}<option value="rows">GitHub issues as task rows</option>{/if}
      {#each sources as s (s.id)}<option value={s.id}>{s.label} column</option>{/each}
    </select></label>
    {#if pick === 'rows'}
      <label>Repository<input bind:value={repo} maxlength="140" autocapitalize="off" autocorrect="off" /></label>
      <p>Open issues become tasks. Title and open or closed follow GitHub every 10 minutes. One way, and they are not copied to Google Tasks.</p>
    {:else if src}
      <label>Show<select bind:value={field}>{#each src.fields as f (f.id)}<option value={f.id}>{f.label}</option>{/each}</select></label>
      <label>Look up by<select bind:value={key}><option value="name">Name</option>{#each columns.filter((c) => !c.feed) as c (c.id)}<option value={c.id}>{c.label}</option>{/each}</select></label>
      {#if pick === 'prices'}<label>Market<select bind:value={market}><option value="crypto">Crypto</option><option value="stock">Stocks</option></select></label>{/if}
      {#if pick === 'github'}<label>Repository for #numbers (optional)<input bind:value={repo} maxlength="140" autocapitalize="off" autocorrect="off" /></label>{/if}
      {#if src.secret}<label>{src.secret} (leave blank if saved)<input type="password" autocomplete="off" bind:value={secret} maxlength="200" /></label>{/if}
      <label>Column name<input bind:value={label} maxlength="80" placeholder={src.fields.find((f) => f.id === field)?.label} /></label>
      <p>Each row needs {src.keyHint}.</p>
    {/if}
    <button class="btn dark" disabled={busy || !sources.length}>{busy ? 'Fetching' : 'Add feed'}</button>
  </form>
  {#if error}<p class="error" role="alert">{error}</p>{/if}
</section>

<style>
  .feeds { margin: 8px 16px 12px; padding: 8px 12px; border: 1px solid var(--rule); border-radius: 6px; max-width: 840px; font-size: 13px; }
  header, .feed { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .feed { padding: 6px 0; border-top: 1px solid var(--rule); margin-top: 6px; }
  .name { flex: 1; min-width: 0; overflow-wrap: anywhere; }
  small { display: block; }
  form { display: flex; flex-wrap: wrap; gap: 8px; align-items: flex-end; margin-top: 8px; }
  label { display: flex; flex-direction: column; gap: 2px; min-width: 0; max-width: 100%; }
  input, select { min-height: 34px; max-width: 100%; border: 1px solid var(--rule); border-radius: 6px; background: #fff; color: var(--ink); font: 14px var(--ui); padding: 0 8px; }
  p { margin: 4px 0; flex-basis: 100%; }
  .error { color: #98251e; }
  @media (max-width: 720px) {
    .feeds { margin: 6px 10px; max-height: 70%; overflow: auto; }
    input, select { font-size: 16px; }
    label { flex: 1 1 140px; }
  }
</style>
