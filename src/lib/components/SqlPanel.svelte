<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { send } from './api';
  import type { SqlResult } from '#lib/accounts/sqlEditor';

  let {table, close}: {table:string; close:()=>void} = $props();
  let sql = $state(untrack(() => `select * from "${table}" limit 100`));
  let result = $state<SqlResult>(), error = $state(''), busy = $state(false);
  let tables = $state<SqlResult['tables']>([]);

  async function run(text:string) {
    busy = true; error = '';
    try {
      const out = await send('POST','/api/sql',{sql:text}) as SqlResult;
      tables = out.tables;
      if (text) result = out;
    } catch (e) { error = (e as Error).message; result = undefined; }
    finally { busy = false; }
  }
  onMount(() => { void run(''); });
</script>

<section class="sql" aria-label="SQL">
  <form onsubmit={(e)=>{e.preventDefault(); if (sql.trim()) void run(sql);}}>
    <textarea aria-label="SQL query" rows="5" spellcheck="false" autocapitalize="off" autocomplete="off" bind:value={sql}
      onkeydown={(e)=>{if (e.key==='Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); e.currentTarget.form?.requestSubmit(); }}}></textarea>
    <div class="row">
      <button class="btn dark" disabled={busy || !sql.trim()}>{busy ? 'Running' : 'Run'}</button>
      <button type="button" class="btn" onclick={close}>Back to table</button>
      <span class="lbl">Read-only, SQLite syntax. Your rows and rows shared with you.</span>
    </div>
  </form>
  {#if tables.length}
    <details><summary>Tables and columns</summary>
      {#each tables as t (t.name)}<p><b>{t.name}</b>: {t.columns.join(', ')}</p>{/each}
    </details>
  {/if}
  {#if error}<p class="error" role="alert">{error}</p>{/if}
  {#if result}
    <p class="lbl" role="status">{result.rows.length} {result.rows.length === 1 ? 'row' : 'rows'}{result.truncated ? ' (first 500 only)' : ''}, {result.ms} ms</p>
    <div class="out"><table class="sh"><thead><tr>{#each result.columns as c, i (i)}<th>{c}</th>{/each}</tr></thead>
      <tbody>{#each result.rows as r, n (n)}<tr>{#each r as v, i (i)}<td title={v ?? 'null'}>{#if v === null}<span class="null">null</span>{:else}{v}{/if}</td>{/each}</tr>{/each}</tbody></table></div>
  {/if}
</section>

<style>
  .sql { display:flex; flex-direction:column; gap:8px; padding:10px 16px; min-width:0; }
  textarea { width:100%; box-sizing:border-box; padding:8px; font:14px var(--mono); border:1px solid var(--rule); border-radius:6px; background:#fff; color:var(--ink); resize:vertical; }
  .row { display:flex; flex-wrap:wrap; gap:8px; align-items:center; margin-top:6px; }
  details { font-size:13px; } details p { margin:4px 0; overflow-wrap:anywhere; }
  .error { color:#98251e; margin:0; white-space:pre-wrap; overflow-wrap:anywhere; }
  p.lbl { margin:0; }
  .out { overflow:auto; max-height:55vh; border-top:1px solid var(--rule); }
  .out table { width:auto; }
  td { max-width:260px; overflow:hidden; white-space:nowrap; text-overflow:ellipsis; padding:4px 8px; }
  th { padding:4px 8px; text-align:left; }
  .null { color:#aaa; }
  @media (max-width:720px) { .sql { padding:8px 10px; } textarea { font-size:16px; } td { max-width:160px; } }
</style>
