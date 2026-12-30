<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { marked } from 'marked';
  import createDOMPurify from 'dompurify';
  import { COLUMN_KINDS, parseItems, type Kind } from '#lib/columnTypes';
  // The bigger editor for tags, lists and markdown.
  let { name, column, value, readonly, save, close }: { name: string; column: { label: string; type: Kind; options: string[] }; value: string; readonly: boolean;
    save: (value: string) => Promise<unknown>; close: () => void } = $props();
  const editor = untrack(() => COLUMN_KINDS[column.type].editor);
  let dialog: HTMLDialogElement;
  let draft = $state(untrack(() => (editor === 'lines' ? parseItems(value).join('\n') : value)));
  let tags = $state(untrack(() => parseItems(value)));
  let extra = $state(''), busy = $state(false);
  let writing = $state(untrack(() => !value && !readonly));
  const choices = $derived([...new Set([...column.options, ...tags])]);
  // Rendered only in the browser: the dialog never exists on the server.
  const purify = createDOMPurify(window);
  purify.addHook('afterSanitizeAttributes', (el) => { if (el.tagName === 'A') { el.setAttribute('target', '_blank'); el.setAttribute('rel', 'noreferrer'); } });
  const html = $derived(editor === 'markdown' ? purify.sanitize(marked.parse(draft, { async: false, breaks: true }), { FORBID_TAGS: ['img', 'style', 'form', 'input', 'button'] }) : '');
  onMount(() => dialog.showModal());
  function addTag() {
    const t = extra.trim();
    if (t && !tags.includes(t)) tags.push(t);
    extra = '';
  }
  async function commit(e: SubmitEvent) {
    e.preventDefault();
    if (editor === 'tags') addTag();
    const next = COLUMN_KINDS[column.type].clean(editor === 'tags' ? JSON.stringify(tags) : draft, column.options);
    busy = true;
    if (next !== null && (await save(next))) close();
    busy = false;
  }
</script>

<dialog bind:this={dialog} aria-label={`${column.label}: ${name}`} onclose={close}>
  <form onsubmit={commit}>
    <h2>{column.label} <span>{name}</span></h2>
    {#if editor === 'tags'}
      {#if readonly}<p>{tags.join(', ') || 'Empty'}</p>
      {:else}
        {#each choices as o (o)}<label class="choice"><input type="checkbox" checked={tags.includes(o)} onchange={(e) => (tags = e.currentTarget.checked ? [...tags, o] : tags.filter((t) => t !== o))} />{o}</label>{/each}
        <div class="new"><input aria-label="New tag" placeholder="New tag" bind:value={extra} maxlength="80" onkeydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addTag(); } }} /><button type="button" class="btn" onclick={addTag}>Add tag</button></div>
      {/if}
    {:else if editor === 'lines'}
      {#if readonly}<ol>{#each parseItems(value) as item, i (i)}<li>{item}</li>{/each}</ol>
      {:else}<textarea aria-label={`${column.label}, one per line`} rows="10" placeholder="One per line" bind:value={draft}></textarea>{/if}
    {:else if writing}
      <textarea aria-label={column.label} rows="14" maxlength="10000" bind:value={draft}></textarea>
    {:else}
      <div class="md">{@html html}</div>
    {/if}
    <div class="buttons">
      {#if editor === 'markdown' && !readonly}<button type="button" class="btn" onclick={() => (writing = !writing)}>{writing ? 'Preview' : 'Edit'}</button>{/if}
      <button type="button" class="btn" onclick={close}>Close</button>
      {#if !readonly}<button class="btn dark" disabled={busy}>Save</button>{/if}
    </div>
  </form>
</dialog>

<style>
  dialog { width: min(640px, calc(100% - 20px)); max-height: calc(100dvh - 20px); padding: 16px; border: 1px solid var(--rule); border-radius: 8px; background: var(--panel); color: var(--ink); font: 15px var(--ui); }
  dialog::backdrop { background: #1c1c1a55; }
  h2 { margin: 0 0 12px; font: 11px var(--mono); text-transform: uppercase; color: #777; }
  h2 span { display: block; margin-top: 2px; font: 600 16px var(--ui); text-transform: none; color: var(--ink); overflow-wrap: anywhere; }
  textarea, .new input { width: 100%; border: 1px solid var(--rule); border-radius: 6px; padding: 8px; font: 16px var(--ui); background: #fff; color: var(--ink); }
  .choice { display: flex; align-items: center; gap: 10px; min-height: 36px; }
  .new { display: flex; gap: 8px; margin-top: 8px; }
  .new button { flex: none; }
  .md { overflow-wrap: anywhere; line-height: 1.5; }
  .md :global(pre) { overflow: auto; padding: 8px; background: #efefea; border-radius: 6px; }
  .md :global(table) { display: block; overflow: auto; border-collapse: collapse; }
  .md :global(td), .md :global(th) { border: 1px solid var(--rule); padding: 4px 8px; }
  .md :global(:first-child) { margin-top: 0; }
  .buttons { display: flex; justify-content: flex-end; gap: 8px; margin-top: 14px; }
</style>
