<script lang="ts">
  import { COLUMN_KINDS, parseItems, type Kind } from '#lib/columnTypes';
  // One cell's editor, chosen by the column type's `editor`.
  let { column, value, readonly, save, open }: { column: { label: string; type: Kind; options: string[] }; value: string; readonly: boolean;
    save: (value: string) => unknown; open: () => void } = $props();
  const type = $derived(COLUMN_KINDS[column.type]);
  // A value that doesn't fit the type stays visible as text, so it can be fixed.
  const fits = $derived(type.clean(value, column.options) !== null);
  const firstLine = (s: string) => (s.split('\n').find((l) => l.trim()) ?? '').replace(/^[#>*\-\s]+|[*_`]/g, '').slice(0, 60);
  function shortDate(v: string) {
    if (!v) return '';
    const d = new Date(`${v.slice(0, 10)}T00:00:00`);
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) });
  }
  let bad = $state(false);
  async function change(el: HTMLInputElement) {
    const next = type.clean(el.value, column.options);
    bad = next === null;
    if (next !== null && !(await save(next))) el.value = value;
  }
</script>

{#if type.editor === 'check' && fits}
  <input type="checkbox" aria-label={column.label} checked={type.clean(value, column.options) === 'true'} disabled={readonly} onchange={(e) => save(e.currentTarget.checked ? 'true' : '')} />
{:else if type.editor === 'select' && !readonly}
  <select aria-label={column.label} {value} onchange={(e) => save(e.currentTarget.value)}>
    <option value=""></option>
    {#if value && !column.options.includes(value)}<option {value}>{value}</option>{/if}
    {#each column.options as o (o)}<option value={o}>{o}</option>{/each}
  </select>
{:else if type.editor === 'tags' || type.editor === 'lines'}
  {#if value || !readonly}<button class="open" aria-label={`Open ${column.label}`} onclick={open}>
    {#if type.editor === 'tags'}{#each parseItems(value) as t, i (i)}<span class="tag">{t}</span>{:else}<span class="add">+</span>{/each}
    {:else}{type.show(value) || '+'}{/if}
  </button>{/if}
{:else if type.editor === 'markdown'}
  {#if value || !readonly}<button class="open" aria-label={`Open ${column.label}`} onclick={open}>{firstLine(value) || '+'}</button>{/if}
{:else if type.editor === 'date' && !readonly && fits}
  <!-- The native picker sits unseen over a short date, so the column isn't as wide as the picker. -->
  <span class="date"><span class:add={!value}>{shortDate(value) || '+'}</span>
    <input type="date" aria-label={column.label} value={value.slice(0, 10)} onclick={(e) => { try { e.currentTarget.showPicker(); } catch { /* the field opens by itself */ } }} onchange={(e) => change(e.currentTarget)} /></span>
{:else}
  <span class="field">
    <input aria-label={column.label} {readonly} size={Math.min(24, Math.max(3, type.show(value).length))} class:num={type.sort === 'number'} class:bad={bad || !fits} title={bad || !fits ? `Not a ${type.label.toLowerCase()}` : undefined}
      inputmode={type.editor === 'decimal' ? 'decimal' : type.editor === 'url' ? 'url' : undefined} value={type.show(value)} onchange={(e) => change(e.currentTarget)} />
    {#if type.editor === 'url' && /^(https?:|mailto:)/i.test(value)}<a href={value} target="_blank" rel="noreferrer" aria-label={`Visit ${column.label}`}>↗</a>{/if}
  </span>
{/if}

<style>
  .field { display: flex; align-items: center; gap: 4px; }
  .field input { font: 14px var(--ui); color: var(--ink); }
  input.num { font-variant-numeric: tabular-nums; }
  input.bad { color: #98251e; text-decoration: underline wavy; }
  select { border: 0; background: transparent; color: var(--ink); font: 14px var(--ui); min-height: 30px; max-width: 130px; }
  .date { position: relative; display: inline-block; min-width: 24px; white-space: nowrap; }
  .date input { position: absolute; inset: 0; width: 100% !important; height: 100%; min-width: 0 !important; opacity: 0; font-size: 16px; }
  .date:focus-within { outline: 1px solid var(--rule); }
  .open { display: block; width: 100%; min-width: 20px; max-width: 160px; min-height: 28px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis;
    text-align: left; border: 0; background: none; padding: 0; color: var(--ink); font: 14px var(--ui); }
  .tag { display: inline-block; margin-right: 4px; padding: 1px 7px; border: 1px solid var(--rule); border-radius: 10px; background: #fff; font-size: 12px; }
  .add { color: #888; }
  @media (max-width: 720px) { select, .field input { font-size: 16px; } .open { max-width: 112px; } select { max-width: 96px; } }
</style>
