<script lang="ts">
  import Shell from '#lib/components/Shell.svelte';
  import { send } from '#lib/components/api';
  import { invalidateAll } from '$app/navigation';
  import type { PageProps } from './$types';
  let {data}: PageProps = $props();
  type Filter = {column:string; op:'contains'|'equals'|'blank'; value:string};
  type Grid = {columns:{id:string,label:string,slug:string}[]; rows:{id:string,name:string,cells:Record<string,string>,projects:{id:string,name:string}[],links:{id:string,name:string}[]}[]; truncated:boolean};
  let active = $state(''), filters = $state<Filter[]>([]), appliedFilters = $state<Filter[]>([]), descending = $state(false), sortBy = $state('name');
  let grid = $state<Grid>(), error = $state(''), busy = $state(false), naming = $state<'table'|'column'|'row'|'note'|null>(null), label = $state(''), note = $state(''), projectRow = $state(''), project = $state(''), noteProject = $state('');
  type ProjectResult = {name:string; rows:{id:string;name:string;fields:{label:string;value:string}[]}[]; truncated:boolean};
  type Target = {id:string;name:string;table:string};
  let sharedProject = $state(''), projectResult = $state<ProjectResult>(), projectError = $state('');
  let linking = $state(''), search = $state(''), targets = $state<Target[] | null>(null), linkError = $state('');
  let seq = 0, projectSeq = 0, targetSeq = 0;
  async function openProject(id:string) {
    sharedProject=id; projectResult=undefined; projectError='';
    const generation=++projectSeq;
    if (!id) return;
    try {
      const result=await send('POST','/api/tables-draft',{projectView:{project:id}}) as ProjectResult;
      if (generation===projectSeq) projectResult=result;
    } catch (e) { if (generation===projectSeq) projectError=(e as Error).message; }
  }
  function startLink(row:string) { linking=row; search=''; targets=null; linkError=''; targetSeq++; }
  async function lookup(e:SubmitEvent) {
    e.preventDefault(); linkError=''; targets=null;
    const generation=++targetSeq;
    try {
      const rows=await send('POST','/api/tables-draft',{linkSearch:{row:linking,term:search}}) as Target[];
      if (generation===targetSeq) targets=rows;
    } catch (e) { if (generation===targetSeq) linkError=(e as Error).message; }
  }
  const blank = ():Filter => ({column:'name',op:'contains',value:''});
  $effect(() => { if (!active && data.tables.length) active = data.tables[0].id; });
  async function refresh() {
    if (!active) return;
    const seqNow = ++seq;
    try {
      const fresh = await send('POST','/api/tables-draft',{query:{table:active, filters:appliedFilters, sortBy, descending}}) as Grid;
      if (seqNow === seq) grid = fresh;
    } catch (e) { if (seqNow === seq) error = (e as Error).message; }
  }
  $effect(() => { if (active) void refresh(); });
  async function change(input: Record<string,unknown>) {
    error = ''; busy = true;
    try {
      const result = await send('POST','/api/tables-draft',input) as {id:string,table?:string};
      if (input.op === 'table') { await invalidateAll(); pick(result.id); }
      else if (input.op === 'quick_note' && result.table) { await invalidateAll(); pick(result.table); await refresh(); }
      else await refresh();
      return true;
    } catch (e) { error = (e as Error).message; return false; }
    finally { busy = false; }
  }
  function pick(id:string) { void openProject(''); startLink(''); active = id; grid = undefined; filters = []; appliedFilters = []; descending = false; sortBy = 'name'; error = ''; }
  function applyFilters() { appliedFilters = filters.map(f=>({...f})); }
  function removeFilter(i:number) { filters = filters.filter((_,n)=>i!==n); applyFilters(); }
  function begin(kind:typeof naming) { naming = kind; label = ''; note = ''; noteProject = ''; }
  async function commit() {
    if (naming === 'note' && note.trim()) {
      if (await change({op:'quick_note',name:note.trim().split('\n')[0].slice(0,70),note,project:noteProject||undefined})) begin(null);
      return;
    }
    if (!naming || !label.trim()) return;
    const fields = naming === 'row' ? {op:'add',name:label,table:active} : {op:naming,label,table:active};
    if (await change(fields)) begin(null);
  }
</script>
<Shell>
  <header class="pagehead"><h1>{sharedProject ? (data.projects.find(p=>p.id===sharedProject)?.name ?? 'Project') : (data.tables.find(t=>t.id===active)?.label ?? 'Tables')}</h1><div class="head-actions"><button class="btn" onclick={()=>begin('note')}>+ Quick note</button><button class="btn dark" onclick={()=>begin('table')}>+ New table</button></div></header>
  <div class="pagebody">
    {#if data.tables.length}<div class="tabs" aria-label="Tables">{#each data.tables as t (t.id)}<button class="btn" class:dark={active===t.id} onclick={()=>pick(t.id)}>{t.label}</button>{/each}</div>{/if}
    {#if data.projects.length}<div class="tools">
      <label class="select"><select aria-label="Project view" value={sharedProject} onchange={(e)=>openProject(e.currentTarget.value)}><option value="">My tables</option>{#each data.projects as p (p.id)}<option value={p.id}>{p.name}</option>{/each}</select><svg viewBox="0 0 12 12" aria-hidden="true"><path d="m2 4 4 4 4-4" /></svg></label>
      {#if sharedProject}<span class="lbl">Rows shared with this project</span>{/if}
    </div>{/if}
    {#if naming}<form class="tools" onsubmit={(e)=>{e.preventDefault();void commit();}}>
      {#if naming === 'note'}
        <label>Quick note<textarea rows="4" maxlength="10000" bind:value={note} placeholder="Type or use your keyboard microphone"></textarea></label>
        {#if data.projects.length}
          <label class="select"><select aria-label="Quick note project" bind:value={noteProject}><option value="">No project (private)</option>{#each data.projects as p (p.id)}<option value={p.id}>{p.name}</option>{/each}</select><svg viewBox="0 0 12 12" aria-hidden="true"><path d="m2 4 4 4 4-4" /></svg></label>
          {#if noteProject}<p>Project members will be able to see this note.</p>{/if}
        {/if}
      {:else}<input aria-label={`${naming} name`} placeholder={naming === 'row' ? 'Name' : `${naming} name`} bind:value={label} />{/if}
      <button class="btn dark" disabled={busy || !(naming === 'note' ? note.trim() : label.trim())}>{naming === 'note' && noteProject ? 'Add and share' : 'Add'}</button><button type="button" class="btn" onclick={()=>begin(null)}>Cancel</button>
    </form>{/if}
    {#if error}<p class="error" role="alert">{error}</p>{/if}
    {#if sharedProject}
      {#if projectError}<p class="error" role="alert">{projectError}</p>
      {:else if projectResult}
        {#if projectResult.rows.length}
          <div class="sheet"><table class="sh"><thead><tr><th>Name</th><th>Fields</th></tr></thead>
          <tbody>{#each projectResult.rows as r (r.id)}<tr><td>{r.name}</td><td>
            {#each r.fields as f}<div class="shared-field"><b>{f.label}</b>: {f.value}</div>{/each}
          </td></tr>{/each}</tbody></table></div>
          {#if projectResult.truncated}<p class="tools lbl">Showing the first 100 rows</p>{/if}
        {:else}<p class="tools">No rows are shared with this project yet.</p>{/if}
      {:else}<p class="tools" role="status">Loading project</p>{/if}
    {:else if active}
      <div class="bar">
        <div class="tools"><b>Filters</b><button class="btn" title="Raw SQL is not enabled in this draft" disabled>Edit SQL</button><button class="btn" onclick={()=>filters=[...filters,blank()]} disabled={filters.length>=8}>+ Filter</button>
          <label class="select"><select aria-label="Sort field" bind:value={sortBy}><option value="name">Sort by name</option>{#each grid?.columns ?? [] as c (c.id)}<option value={c.id}>{c.label}</option>{/each}</select><svg viewBox="0 0 12 12" aria-hidden="true"><path d="m2 4 4 4 4-4" /></svg></label>
          <label class="select"><select aria-label="Sort direction" bind:value={descending}><option value={false}>A to Z</option><option value={true}>Z to A</option></select><svg viewBox="0 0 12 12" aria-hidden="true"><path d="m2 4 4 4 4-4" /></svg></label>
        </div>
        {#each filters as f, i}
          <form class="tools" onsubmit={(e)=>{e.preventDefault();applyFilters();}}>
            <span class="lbl">{i ? 'And' : 'Where'}</span>
            <label class="select"><select aria-label="Field" bind:value={f.column}><option value="name">Name</option>{#each grid?.columns ?? [] as c (c.id)}<option value={c.id}>{c.label}</option>{/each}</select><svg viewBox="0 0 12 12" aria-hidden="true"><path d="m2 4 4 4 4-4" /></svg></label>
            <label class="select"><select aria-label="Condition" bind:value={f.op}><option value="contains">contains</option><option value="equals">equals</option><option value="blank">is blank</option></select><svg viewBox="0 0 12 12" aria-hidden="true"><path d="m2 4 4 4 4-4" /></svg></label>
            {#if f.op !== 'blank'}<input aria-label="Value" bind:value={f.value} maxlength="400" />{/if}
            <button class="btn">Apply</button><button type="button" class="btn" aria-label="Remove filter" onclick={()=>removeFilter(i)}>×</button>
          </form>
        {/each}
      </div>
      {#if grid}
        <div class="sheet"><table class="sh"><thead><tr><th>Name</th>{#each grid.columns as c (c.id)}<th>{c.label}</th>{/each}<th>Projects</th><th>Linked to</th><th><button class="btn" onclick={()=>begin('column')}>+ Column</button></th></tr></thead>
          <tbody>{#each grid.rows as r (r.id)}<tr>
            <td><input aria-label="Name" value={r.name} onchange={(e)=>change({op:'rename',row:r.id,name:e.currentTarget.value})} /></td>
            {#each grid.columns as c (c.id)}<td><input aria-label={c.label} value={r.cells[c.id] ?? ''} onchange={(e)=>change({op:'cell',row:r.id,column:c.id,value:e.currentTarget.value})} /></td>{/each}
            <td>{#each r.projects as p (p.id)}<div>{p.name} <button class="btn" disabled={busy} aria-label={`Remove from ${p.name}`} onclick={()=>change({op:'unshare',row:r.id,project:p.id})}>×</button></div>{/each}
              {#if projectRow === r.id}
                <form onsubmit={async(e)=>{e.preventDefault();if(await change({op:'project',row:r.id,project})) projectRow='';}}>
                  <label class="select"><select aria-label="Project to link" bind:value={project}><option value="">Choose project</option>{#each data.projects as p (p.id)}<option value={p.id}>{p.name}</option>{/each}</select><svg viewBox="0 0 12 12" aria-hidden="true"><path d="m2 4 4 4 4-4" /></svg></label>
                  <p>Project members will be able to see this row.</p><button class="btn" disabled={!project || busy}>Share row</button><button type="button" class="btn" onclick={()=>projectRow=''}>Cancel</button>
                </form>
              {:else}<button class="btn" onclick={()=>{projectRow=r.id;project='';}}>+ Project</button>{/if}
            </td><td>{#each r.links as l (l.id)}<span class="linked-row">{l.name}</span>{/each}
              {#if linking === r.id}
                <form onsubmit={lookup}><input aria-label="Find row to link" bind:value={search} maxlength="120" /><button class="btn" disabled={search.trim().length<2}>Find</button><button class="btn" type="button" onclick={()=>startLink('')}>Cancel</button></form>
                {#if linkError}<p role="alert">{linkError}</p>{/if}
                {#if targets}{#each targets as target (target.id)}<button class="btn" disabled={busy} onclick={async()=>{if(await change({op:'link',from:r.id,to:target.id})) startLink('');}}>{target.name} · {target.table}</button>{:else}<p>No matching rows.</p>{/each}{/if}
              {:else}<button class="btn" onclick={()=>startLink(r.id)}>+ Link</button>{/if}
            </td><td></td>
          </tr>{/each}</tbody>
        </table></div>
        <div class="tools"><button class="btn" onclick={()=>begin('row')}>+ Row</button><span class="lbl">{grid.rows.length}{grid.truncated ? '+' : ''} {grid.rows.length === 1 && !grid.truncated ? 'row' : 'rows'}</span></div>
      {:else}<p class="tools" role="status">Loading table</p>{/if}
    {:else}<p class="tools">Create a table to start.</p>{/if}
  </div>
</Shell>
<style>
  .pagehead { justify-content: space-between; } .head-actions{display:flex;gap:8px;flex-wrap:wrap;} textarea{display:block;width:min(68vw, 520px);min-height:74px;padding:.5rem;font:16px var(--ui);border:1px solid var(--rule);border-radius:6px;}
  .tools,.tabs { display:flex; align-items:center; gap:8px; flex-wrap:wrap; padding:8px 16px; }
  .bar,.tabs { border-bottom:1px solid var(--rule); } .bar { background:#f5f5f1; padding:4px 0; }
  .error { margin:8px 16px; color:#98251e; }
  .select { position:relative; display:inline-flex; align-items:center; }
  select { appearance:none; padding-right:29px; }
  .select svg { position:absolute; right:9px; top:50%; transform:translateY(-50%); pointer-events:none; width:12px; height:12px; fill:none; stroke:#444; stroke-width:1.35px; }
  input,select { background:#fff; border:1px solid var(--rule); border-radius:6px; color:var(--ink); min-height:34px; font:14px var(--ui); padding-left:8px; }
  .sheet { overflow:auto; }.sheet input { width:100%; min-width:130px; border-color:transparent; background:transparent; }
  .linked-row { display:block; }
  .shared-field { white-space:pre-wrap; overflow-wrap:anywhere; }
  .sheet input:focus { border-color:var(--rule); background:#fff; }
  @media (max-width:720px) { input,select { font-size:16px; } .btn,select {min-height:40px} .tools,.tabs {padding-left:12px;padding-right:12px} }
</style>
