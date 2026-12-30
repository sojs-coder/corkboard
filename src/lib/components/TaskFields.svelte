<script lang="ts">
  import { onMount } from 'svelte';
  import { goto, invalidateAll } from '$app/navigation';
  import { send } from './api';

  let {task, writable, changed}: {task:string; writable:boolean; changed:()=>Promise<void>} = $props();
  type Editor = {relations:{id:string;name:string;links:{id:string;label:string}[]}[]; rows:{id:string;name:string;items:{value:string;label:string}[]}[]; sessions:{id:string;url:string;createdAt:string}[]; people:string[]; contacts:string[]; pinned:string; projects:{id:string;name:string;cards:{value:string;label:string}[]}[]};
  let editor = $state<Editor>(), error = $state(''), busy = $state(false);
  const path = $derived(`/api/tasks/${encodeURIComponent(task)}`);
  const load = async () => { editor = await send('POST','/api/tables-draft',{taskEditor:task}) as Editor; };
  onMount(() => { void load().catch((e)=>error=(e as Error).message); });

  async function run(work:()=>Promise<unknown>) {
    busy = true; error = '';
    try { await work(); await changed(); } catch (e) { error = (e as Error).message; }
    // Read back either way, so the fields show what was saved.
    finally { await load().catch(()=>{}); busy = false; }
  }
  const setPeople = (people:string[]) => run(()=>send('PATCH',path,{people}));
  const setLinks = (column:string, ids:string[]) => run(()=>send('PATCH',path,{fields:{[column]:ids.length ? ids : null}}));
  // The task's own project, made the first time: its notes and files, as its board held them.
  async function openProject() {
    busy = true; error = '';
    try {
      const {boardId} = await send('POST',`${path}/board`) as {boardId:string};
      // Reload first: the page only opens a project it has been told about.
      await invalidateAll();
      await goto(`/tables?table=items&project=${encodeURIComponent(boardId)}`);
    } catch (e) { error = (e as Error).message; busy = false; }
  }
  function pin(value:string) {
    const [kind,boardId,cardId] = value.split(':');
    void run(()=>send('POST',`${path}/pin`, !value ? {boardId:null} : kind==='b' ? {boardId} : {boardId,cardId}));
  }
</script>

{#if error}<p class="login-error" role="alert">{error}</p>{/if}
{#if editor}
  <div class="field">
    <b>People</b>
    <span class="people">
      {#each editor.people as p (p)}
        <span class="sh-chip">{p}{#if writable}<button type="button" disabled={busy} aria-label={`Remove ${p}`} onclick={()=>setPeople(editor!.people.filter((x)=>x!==p))}>×</button>{/if}</span>
      {/each}
      {#if writable}
        <select aria-label="Add person" disabled={busy} value="" onchange={(e)=>{const v=e.currentTarget.value; e.currentTarget.value=''; if (v) void setPeople([...editor!.people,v]);}}>
          <option value="">+ Person</option>
          {#each editor.contacts.filter((c)=>!editor!.people.includes(c)) as c (c)}<option value={c}>{c}</option>{/each}
        </select>
      {/if}
    </span>
  </div>
  <label class="field">
    <b>Pinned to</b>
    <select disabled={!writable || busy} value={editor.pinned} onchange={(e)=>pin(e.currentTarget.value)}>
      <option value="">Loose</option>
      {#each editor.projects as p (p.id)}
        <optgroup label={p.name}>
          <option value={`b:${p.id}`}>{p.name}</option>
          {#each p.cards as c (c.value)}<option value={c.value}>{c.label}</option>{/each}
        </optgroup>
      {/each}
    </select>
  </label>
  {#each editor.relations as r (r.id)}
    {@const held = r.links.map((l)=>l.id)}
    <div class="field">
      <b>{r.name}</b>
      <span class="people">
        {#each r.links as l (l.id)}
          <span class="sh-chip"><span class="text">{l.label}</span>{#if writable}<button type="button" disabled={busy} aria-label={`Unlink ${l.label}`} onclick={()=>setLinks(r.id,held.filter((x)=>x!==l.id))}>×</button>{/if}</span>
        {/each}
        {#if writable}
          <select aria-label={`Add to ${r.name}`} disabled={busy} value="" onchange={(e)=>{const v=e.currentTarget.value; e.currentTarget.value=''; if (v) void setLinks(r.id,[...held,v]);}}>
            <option value="">+ Link</option>
            {#each editor.rows as p (p.id)}
              <optgroup label={p.name}>{#each p.items.filter((i)=>!held.includes(i.value)) as i (i.value)}<option value={i.value}>{i.label}</option>{/each}</optgroup>
            {/each}
          </select>
        {/if}
      </span>
    </div>
  {/each}
  {#if editor.sessions.length}
    <div class="field"><b>Sessions</b>
      {#each editor.sessions as s (s.id)}<a href={s.url} target="_blank" rel="noopener noreferrer">Session, {new Date(s.createdAt).toLocaleString()} ↗</a>{/each}
    </div>
  {/if}
  {#if writable}<p><button type="button" disabled={busy} onclick={openProject}>Open task project</button></p>{/if}
{:else if !error}<p role="status">Loading people and pin</p>{/if}

<style>
  .field { display:flex; flex-direction:column; gap:4px; margin:10px 0; min-width:0; }
  .people { display:flex; flex-wrap:wrap; gap:6px; align-items:center; }
  .people .sh-chip { display:inline-flex; align-items:center; gap:2px; max-width:100%; min-width:0; }
  .text { min-width:0; overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
  .people button { flex:none; border:0; background:none; cursor:pointer; min-width:28px; min-height:28px; }
  select { max-width:100%; min-height:34px; font:16px var(--ui); background:#fff; border:1px solid var(--rule); border-radius:6px; }
</style>
