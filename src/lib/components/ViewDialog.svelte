<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { COLUMN_KINDS, OP_LABELS, SORT_LABELS, type Kind, type Op } from '#lib/columnTypes';
  // Edits one filter, or the sort, so the bar above the table only needs a chip for each.
  type Filter = { column: string; op: Op; value: string };
  type Sort = { column: string; descending: boolean };
  let { columns, filter, sort, save, remove, close }: {
    columns: { id: string; label: string; type: Kind; options: string[] }[]; filter?: Filter; sort?: Sort;
    save: (next: Filter | Sort) => void; remove?: () => void; close: () => void } = $props();
  let dialog: HTMLDialogElement;
  let column = $state(untrack(() => (filter ?? sort)!.column));
  let op = $state(untrack(() => filter?.op ?? 'contains')), value = $state(untrack(() => filter?.value ?? ''));
  let descending = $state(untrack(() => sort?.descending ?? false));
  const picked = $derived(columns.find((c) => c.id === column));
  const type = $derived(COLUMN_KINDS[picked?.type ?? 'text']);
  const needsValue = $derived(op !== 'blank' && type.editor !== 'check');
  onMount(() => dialog.showModal());
  function reset() {
    op = type.ops[0];
    value = type.editor === 'check' ? 'true' : type.editor === 'select' ? (picked?.options[0] ?? '') : '';
  }
  function commit(e: SubmitEvent) {
    e.preventDefault();
    if (filter) {
      if (needsValue && !value.trim()) return;
      save({ column, op, value });
    } else save({ column, descending });
    close();
  }
</script>

<dialog bind:this={dialog} aria-label={filter ? 'Filter' : 'Sort'} onclose={close}>
  <form onsubmit={commit}>
    <h2>{filter ? 'Filter' : 'Sort'}</h2>
    <label>Field<select aria-label="Field" bind:value={column} onchange={() => filter && reset()}><option value="name">Name</option>{#each columns as c (c.id)}<option value={c.id}>{c.label}</option>{/each}</select></label>
    {#if filter}
      <label>Condition<select aria-label="Condition" bind:value={op}>{#each type.ops as o (o)}<option value={o}>{OP_LABELS[type.sort]?.[o] ?? OP_LABELS.text[o]}</option>{/each}</select></label>
      {#if needsValue}
        <label>Value
          {#if type.editor === 'select' && picked?.options.length}<select aria-label="Value" bind:value>{#each picked.options as o (o)}<option value={o}>{o}</option>{/each}</select>
          {:else}<input aria-label="Value" type={type.editor === 'date' ? 'date' : 'text'} inputmode={type.editor === 'decimal' ? 'decimal' : undefined} bind:value maxlength="400" />{/if}
        </label>
      {/if}
    {:else}
      <label>Order<select aria-label="Sort direction" bind:value={descending}><option value={false}>{SORT_LABELS[type.sort][0]}</option><option value={true}>{SORT_LABELS[type.sort][1]}</option></select></label>
    {/if}
    <div class="buttons">
      {#if remove}<button type="button" class="btn remove" onclick={() => { remove(); close(); }}>Remove</button>{/if}
      <button type="button" class="btn" onclick={close}>Cancel</button>
      <button class="btn dark" disabled={!!filter && needsValue && !value.trim()}>Apply</button>
    </div>
  </form>
</dialog>

<style>
  dialog { width: min(360px, calc(100% - 20px)); max-height: calc(100dvh - 20px); padding: 16px; border: 1px solid var(--rule); border-radius: 8px; background: var(--panel); color: var(--ink); font: 14px var(--ui); }
  dialog::backdrop { background: #1c1c1a55; }
  h2 { margin: 0 0 12px; font-size: 16px; }
  label { display: flex; flex-direction: column; gap: 4px; margin-bottom: 10px; }
  select, input { box-sizing: border-box; width: 100%; min-width: 0; min-height: 36px; border: 1px solid var(--rule); border-radius: 6px; padding: 6px 8px; font: 16px var(--ui); background: #fff; color: var(--ink); }
  .buttons { display: flex; justify-content: flex-end; gap: 8px; margin-top: 14px; }
  .btn { font: 13px var(--ui); border-color: var(--rule); background: #fff; }
  .btn.dark { border-color: var(--ink); background: var(--ink); }
  .btn:disabled { opacity: .45; }
  .remove { margin-right: auto; border-color: transparent; background: transparent; color: #98251e; }
</style>
