<script lang="ts">
  import { send } from './api';
  import Attachments from './cells/Attachments.svelte';
  import TaskFields from './TaskFields.svelte';
  import type { RowSource } from '#lib/accounts/tables';
  import type { TaskAttachment } from '#lib/sheets';

  let {name, source, deletable, writable, close, remove, changed}: {
    name:string; source:RowSource|null; deletable:boolean; writable:boolean;
    close:()=>void; remove:()=>Promise<boolean>; changed:()=>Promise<void>;
  } = $props();
  let error = $state(''), busy = $state(false);
  const gh = $derived(source?.github);
  const file = $derived(source?.board && source.fileId ? `/api/v2/boards/${encodeURIComponent(source.board)}/files/${encodeURIComponent(source.fileId)}` : null);
  const address = $derived(source?.kind==='link' ? /https?:\/\/\S+/i.exec(name)?.[0] : undefined);
  const repo = $derived(gh?.repo ? `https://github.com/${gh.repo}` : '');

  async function run(work:()=>Promise<unknown>) {
    busy = true; error = '';
    try { await work(); await changed(); } catch (e) { error = (e as Error).message; }
    finally { busy = false; }
  }
  const start = () => run(()=>send('POST',`/api/tasks/${encodeURIComponent(source!.id)}/start`));
  const attach = (attachments:TaskAttachment[]) => run(()=>send('PATCH',`/api/tasks/${encodeURIComponent(source!.id)}`,{attachments}));
  async function destroy() {
    if (!confirm(`Delete “${name}”? This can't be undone.`)) return;
    busy = true;
    if (await remove()) close(); else error = 'That row could not be deleted.';
    busy = false;
  }
</script>

<svelte:window onkeydown={(e)=>e.key==='Escape' && close()} />
<div class="dialog-backdrop" role="presentation" onpointerdown={(e)=>e.target===e.currentTarget && close()}>
  <div class="dialog" role="dialog" aria-label={name}>
    <h2>{name}</h2>
    {#if error}<p class="login-error" role="alert">{error}</p>{/if}
    {#if file}
      {#if source?.kind==='photo'}<img src={file} alt={source.fileName ?? name} />{/if}
      <p><a href={file} target="_blank" rel="noopener noreferrer">Open {source?.fileName ?? 'file'}</a> · <a href={`${file}?download`}>Download</a></p>
    {/if}
    {#if address}<p><a href={address} target="_blank" rel="noopener noreferrer">Open link ↗</a></p>{/if}
    {#if gh}
      <p class="tags">
        {#if gh.issue}<a class="sh-chip" href={`${repo}/issues/${gh.issue}`} target="_blank" rel="noopener noreferrer">#{gh.issue}</a>{/if}
        {#if gh.pr}<a class="sh-chip" href={gh.url ?? `${repo}/pull/${gh.pr}`} target="_blank" rel="noopener noreferrer">PR #{gh.pr}{gh.draft ? ' draft' : ''}{gh.state==='merged' ? ' merged' : ''}</a>{/if}
        {#if gh.ci}<span class="sh-tag">CI {gh.ci}</span>{/if}
        {#if gh.review}<span class="sh-tag">{gh.review}</span>{/if}
      </p>
      {#if gh.issue && !gh.pr}<button disabled={busy} onclick={start}>▶ Start session</button>{/if}
    {/if}
    {#if source?.family==='task'}<TaskFields task={source.id} {writable} {changed} />{/if}
    {#if source?.family==='task'}<Attachments value={source.attachments ?? []} uploadBoard={source.board} onchange={attach} />{/if}
    <div class="dialog-buttons">
      {#if deletable}<button class="danger" disabled={busy} onclick={destroy}>Delete</button>{/if}
      <button onclick={close}>Close</button>
    </div>
  </div>
</div>
<style>
  img { max-width:100%; max-height:50vh; object-fit:contain; }
  h2 { overflow-wrap:anywhere; max-height:30vh; overflow:auto; }
  .tags { display:flex; flex-wrap:wrap; gap:4px; }
  .danger { color:#98251e; margin-right:auto; }
</style>
