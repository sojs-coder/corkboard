<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { COLUMN_KINDS, KIND_IDS, type Kind } from '#lib/columnTypes';
  let { column, save, close }: { column: { label: string; type: Kind; options: string[] }; save: (type: Kind, options: string[]) => Promise<unknown>; close: () => void } = $props();
  let dialog: HTMLDialogElement;
  let type = $state(untrack(() => column.type)), options = $state(untrack(() => column.options.join('\n'))), busy = $state(false);
  onMount(() => dialog.showModal());
  async function commit(e: SubmitEvent) {
    e.preventDefault();
    busy = true;
    if (await save(type, options.split('\n').map((o) => o.trim()).filter(Boolean))) close();
    busy = false;
  }
</script>

<dialog bind:this={dialog} aria-label={`Type of ${column.label}`} onclose={close}>
  <form onsubmit={commit}>
    <h2>{column.label}</h2>
    <label>Type<select bind:value={type}>{#each KIND_IDS as k (k)}<option value={k}>{COLUMN_KINDS[k].label}</option>{/each}</select></label>
    {#if COLUMN_KINDS[type].options}<label>Options, one per line<textarea rows="6" bind:value={options} placeholder="Leave empty to use the column's current values"></textarea></label>{/if}
    <p>Stored values are kept as they are.</p>
    <div class="buttons"><button type="button" class="btn" onclick={close}>Cancel</button><button class="btn dark" disabled={busy}>Save</button></div>
  </form>
</dialog>

<style>
  dialog { width: min(420px, calc(100% - 20px)); max-height: calc(100dvh - 20px); padding: 16px; border: 1px solid var(--rule); border-radius: 8px; background: var(--panel); color: var(--ink); font: 14px var(--ui); }
  dialog::backdrop { background: #1c1c1a55; }
  h2 { margin: 0 0 12px; font-size: 16px; }
  label { display: flex; flex-direction: column; gap: 4px; margin-bottom: 10px; }
  select, textarea { width: 100%; min-height: 36px; border: 1px solid var(--rule); border-radius: 6px; padding: 6px 8px; font: 16px var(--ui); background: #fff; color: var(--ink); }
  p { margin: 0; color: #777; font-size: 12px; }
  .buttons { display: flex; justify-content: flex-end; gap: 8px; margin-top: 14px; }
</style>
