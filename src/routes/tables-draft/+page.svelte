<script lang="ts">
  import Shell from '#lib/components/Shell.svelte';
  import FeedPanel from '#lib/components/FeedPanel.svelte';
  import { send } from '#lib/components/api';
  import { invalidateAll } from '$app/navigation';
  import { recordText } from '#lib/accounts/cellText';
  import TableCell from '#lib/components/TableCell.svelte';
  import CellDialog from '#lib/components/CellDialog.svelte';
  import ColumnDialog from '#lib/components/ColumnDialog.svelte';
  import { COLUMN_KINDS, KIND_IDS, OP_LABELS, SORT_LABELS, type Kind, type Op } from '#lib/columnTypes';
  import type { PageProps } from './$types';
  let {data}: PageProps = $props();
  type Filter = {column:string; op:Op; value:string};
  let editing = $state<{row:string;name:string;column:Column;value:string;readonly:boolean}>(), typing = $state<Column>();
  let newType = $state<Kind>('text'), newOptions = $state('');
  const splitOptions = (s:string) => s.split(',').map(x=>x.trim()).filter(Boolean);
  const columnOf = (id:string) => grid?.columns.find(c=>c.id===id);
  const kindOf = (id:string) => COLUMN_KINDS[columnOf(id)?.type ?? 'text'];
  type Link = {id:string;row:string;name:string;color:string|null};
  type FileLink = {label:string;href:string};
  type Original = {family:'item'|'task';payload:unknown;files:FileLink[]};
  type Originals = {entries:{scope:string;key:string;payload:unknown;files:FileLink[]}[];truncated:boolean};
  type OriginalKind = 'column'|'person_fields';
  // Set by the app itself; editing them here would break files, types or sync.
  const fixed = ['kind','file_id','file_name','people','source'];
  type Column = {id:string,label:string,slug:string,feed:boolean,type:Kind,options:string[],fixed:boolean,typeFixed:boolean};
  type Grid = {columns:Column[]; rows:{id:string,name:string,cells:Record<string,string>,projects:{id:string,name:string}[],links:Link[],imported:boolean,locked?:string[]}[]; truncated:boolean};
  let pageOffset=$state(0), projectOffset=$state(0), originalOffset=$state(0);
  let original=$state<Original>(), originals=$state<Originals>(), originalsKind=$state<OriginalKind>(), detailError=$state('');
  let detailSeq=0;
  type AttachmentLink = {name:string,url:string};
  function attachmentLinks(detail:Original):AttachmentLink[] {
    const payload=detail.payload as {attachments?:unknown}|null;
    if (detail.family!=='task' || !Array.isArray(payload?.attachments)) return [];
    return payload.attachments.flatMap(a=>a && typeof a.name==='string' && typeof a.url==='string' && /^(https?:|mailto:)/i.test(a.url)
      ? [{name:a.name,url:a.url}] : []);
  }
  async function inspectOriginal(row:string) {
    const generation=++detailSeq; original=undefined; originals=undefined; originalsKind=undefined; detailError='';
    try { const r=await send('POST','/api/tables-draft',{original:{row}}) as Original; if (generation===detailSeq) original=r; }
    catch (e) { if (generation===detailSeq) detailError=(e as Error).message; }
  }
  async function inspectOriginals(kind:OriginalKind,offset=0) {
    const generation=++detailSeq; original=undefined; originals=undefined; originalsKind=kind; originalOffset=offset; detailError='';
    try { const r=await send('POST','/api/tables-draft',{originals:{kind,offset}}) as Originals; if (generation===detailSeq) originals=r; }
    catch (e) { if (generation===detailSeq) detailError=(e as Error).message; }
  }
  function closeDetails() { ++detailSeq; original=undefined; originals=undefined; originalsKind=undefined; detailError=''; }
  let active = $state(''), filters = $state<Filter[]>([]), appliedFilters = $state<Filter[]>([]), descending = $state(false), sortBy = $state('name');
  let grid = $state<Grid>(), error = $state(''), busy = $state(false), naming = $state<'table'|'column'|'row'|'note'|null>(null), label = $state(''), note = $state(''), projectRow = $state(''), project = $state(''), noteProject = $state('');
  const sortKind = $derived(kindOf(sortBy).sort);
  type ProjectResult = {name:string; rows:{id:string;name:string;fields:{label:string;value:string}[];imported:boolean;links:Link[]}[]; truncated:boolean};
  type Target = {id:string;name:string;table:string};
  let sharedProject = $state(''), projectResult = $state<ProjectResult>(), projectError = $state('');
  let linking = $state(''), search = $state(''), targets = $state<Target[] | null>(null), linkError = $state('');
  let seq = 0, projectSeq = 0, targetSeq = 0;
  async function openProject(id:string,offset=0) {
    sharedProject=id; projectOffset=offset; projectResult=undefined; projectError=''; closeDetails();
    const generation=++projectSeq;
    if (!id) return;
    try {
      const result=await send('POST','/api/tables-draft',{projectView:{project:id,offset}}) as ProjectResult;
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
      const fresh = await send('POST','/api/tables-draft',{query:{table:active, filters:appliedFilters, sortBy, descending, offset:pageOffset}}) as Grid;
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
  function pick(id:string) { feeds=false; editing=undefined; typing=undefined; void openProject(''); startLink(''); active = id; pageOffset=0; grid = undefined; filters = []; appliedFilters = []; descending = false; sortBy = 'name'; error = ''; }
  const complete = (f:Filter) => f.op==='blank' || kindOf(f.column).editor==='check' || f.value.trim()!=='';
  function applyFilters() {
    const next = filters.filter(complete).map(f=>({...f}));
    if (JSON.stringify(next)===JSON.stringify(appliedFilters)) return;
    pageOffset=0; appliedFilters = next;
  }
  function removeFilter(i:number) { filters = filters.filter((_,n)=>i!==n); applyFilters(); }
  function begin(kind:typeof naming) { naming = kind; label = ''; newType = 'text'; newOptions = ''; note = ''; noteProject = ''; }
  // Phones: tables live in the sidebar drawer, filters and sort behind one button.
  let tools = $state(false), feeds = $state(false);
  const title = $derived(sharedProject ? (data.projects.find(p=>p.id===sharedProject)?.name ?? 'Project') : (data.tables.find(t=>t.id===active)?.label ?? 'Tables'));
  const mobileNav = $derived([
    {label:'Tables', items:[
      ...data.tables.map(t=>({id:t.id, label:t.label, on:!sharedProject && active===t.id, run:()=>pick(t.id)})),
      ...(data.writable ? [{id:'new', label:'+ New table', ghost:true, run:()=>begin('table')}] : []),
      ...(data.writable && active && !sharedProject ? [{id:'feeds', label:'Data feeds', ghost:true, run:()=>{feeds=true;tools=false;}}] : []),
    ]},
    ...(data.projects.length ? [{label:'Shared with project', items:data.projects.map(p=>({id:p.id, label:p.name, on:sharedProject===p.id, run:()=>void openProject(p.id)}))}] : []),
  ]);
  async function commit() {
    if (naming === 'note' && note.trim()) {
      if (await change({op:'quick_note',name:note.trim().split('\n')[0].slice(0,70),note,project:noteProject||undefined})) begin(null);
      return;
    }
    if (!naming || !label.trim()) return;
    const fields = naming === 'row' ? {op:'add',name:label,table:active} : naming === 'column' ? {op:'column',label,table:active,type:newType,options:splitOptions(newOptions)} : {op:naming,label,table:active};
    if (await change(fields)) begin(null);
  }
</script>
{#snippet mobileBar()}
  <h1 class="mtitle">{title}</h1>
  {#if data.writable}<button class="mbtn" onclick={()=>begin('note')}>+ Note</button>{:else}<span class="lbl">Read-only</span>{/if}
  {#if !sharedProject && active}<button class="mbtn" class:on={tools} aria-expanded={tools} aria-controls="table-tools" onclick={()=>tools=!tools}>Filter{appliedFilters.length ? ` (${appliedFilters.length})` : ''}</button>{/if}
{/snippet}
<Shell {mobileBar} {mobileNav}>
  <header class="pagehead"><h1>{title}</h1><div class="head-actions">{#if data.writable}<button class="btn" onclick={()=>begin('note')}>+ Quick note</button><button class="btn dark" onclick={()=>begin('table')}>+ New table</button>{:else}<span class="lbl">Read-only preview</span>{/if}</div></header>
  <div class="pagebody">
    <div class="tools wide originals"><button class="btn" onclick={()=>inspectOriginals('column')}>Original columns</button><button class="btn" onclick={()=>inspectOriginals('person_fields')}>Original People fields</button>{#if data.writable && active && !sharedProject}<button class="btn" aria-expanded={feeds} onclick={()=>feeds=!feeds}>Data feeds</button>{/if}</div>
    {#if feeds && active && !sharedProject && grid}{#key active}<FeedPanel table={active} tableName={title} columns={grid.columns} issues={data.tables.find(t=>t.id===active)?.slug==='tasks'} changed={refresh} close={()=>feeds=false} />{/key}{/if}
    {#if detailError}<p class="error" role="alert">{detailError}</p>{/if}
    {#if original || originalsKind}
      <section class="original" aria-label="Original data"><header><b>{original ? 'Original row' : originalsKind==='column' ? 'Original columns' : 'Original People fields'}</b> <button class="btn" onclick={closeDetails}>Close</button></header>
      {#if original}
        {#if original.files.length || attachmentLinks(original).length}<ul aria-label="Attachments">
          {#each original.files as file}<li><a href={file.href}>{file.label}</a></li>{/each}
          {#each attachmentLinks(original) as file}<li><a href={file.url} target="_blank" rel="noreferrer">{file.name}</a></li>{/each}
        </ul>{/if}
        <pre>{recordText(original.payload)}</pre>
      {:else if originals && originalsKind}
        {#each originals.entries as e}<details><summary>{(e.payload as {name?:string}|null)?.name ?? e.key}</summary>
          {#each e.files as file}<a href={file.href}>{file.label}</a>{/each}<pre>{recordText(e.payload)}</pre></details>{:else}<p>No originals in this view.</p>{/each}
        {#if originalOffset>0}<button class="btn" onclick={()=>originalsKind && inspectOriginals(originalsKind,originalOffset-50)}>Previous</button>{/if}
        {#if originals.truncated}<button class="btn" onclick={()=>originalsKind && inspectOriginals(originalsKind,originalOffset+50)}>Next</button>{/if}
      {:else if !detailError}<p role="status">Loading originals</p>{/if}
      </section>
    {/if}
    {#if data.tables.length}<div class="tabs wide" aria-label="Tables">{#each data.tables as t (t.id)}<button class="btn" class:dark={active===t.id} onclick={()=>pick(t.id)}>{t.label}</button>{/each}</div>{/if}
    {#if data.projects.length}<div class="tools" class:wide={!sharedProject}>
      <label class="select wide"><select aria-label="Project view" value={sharedProject} onchange={(e)=>openProject(e.currentTarget.value)}><option value="">My tables</option>{#each data.projects as p (p.id)}<option value={p.id}>{p.name}</option>{/each}</select><svg viewBox="0 0 12 12" aria-hidden="true"><path d="m2 4 4 4 4-4" /></svg></label>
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
      {#if naming === 'column'}
        <label class="select"><select aria-label="Column type" bind:value={newType}>{#each KIND_IDS as k (k)}<option value={k}>{COLUMN_KINDS[k].label}</option>{/each}</select><svg viewBox="0 0 12 12" aria-hidden="true"><path d="m2 4 4 4 4-4" /></svg></label>
        {#if COLUMN_KINDS[newType].options}<input aria-label="Options, separated by commas" placeholder="Options, comma separated" bind:value={newOptions} />{/if}
      {/if}
      <button class="btn dark" disabled={busy || !(naming === 'note' ? note.trim() : label.trim())}>{naming === 'note' && noteProject ? 'Add and share' : 'Add'}</button><button type="button" class="btn" onclick={()=>begin(null)}>Cancel</button>
    </form>{/if}
    {#if error}<p class="error" role="alert">{error}</p>{/if}
    {#if sharedProject}
      {#if projectError}<p class="error" role="alert">{projectError}</p>
      {:else if projectResult}
        {#if projectResult.rows.length}
          <div class="sheet"><table class="sh shared"><thead><tr><th>Name</th><th>Fields</th></tr></thead>
          <tbody>{#each projectResult.rows as r (r.id)}<tr><td>{r.name}</td><td>
            {#each r.fields as f}<div class="shared-field"><b>{f.label}</b>: {f.value}</div>{/each}
            {#each r.links as l (l.id)}<div class="linked-row">Linked to {l.name}{l.color ? ` (${l.color})` : ''}</div>{/each}
            {#if r.imported}<button class="btn" onclick={()=>inspectOriginal(r.id)}>Original and attachments</button>{/if}
          </td></tr>{/each}</tbody></table></div>
          <div class="tools">{#if projectOffset>0}<button class="btn" onclick={()=>openProject(sharedProject,projectOffset-100)}>Previous</button>{/if}{#if projectResult.truncated}<button class="btn" onclick={()=>openProject(sharedProject,projectOffset+100)}>Next</button>{/if}</div>
        {:else}<p class="tools">No rows are shared with this project yet.</p>{/if}
      {:else}<p class="tools" role="status">Loading project</p>{/if}
    {:else if active}
      <div class="bar" class:open={tools} id="table-tools">
        <div class="tools sortline"><b class="wide">Filters</b><button class="btn wide" title="Raw SQL is not enabled in this draft" disabled>Edit SQL</button><button class="btn" onclick={()=>filters=[...filters,blank()]} disabled={filters.length>=8}>+ Filter</button>
          <span class="group"><label class="select"><select aria-label="Sort field" bind:value={sortBy} onchange={()=>{pageOffset=0;}}><option value="name">Sort by name</option>{#each grid?.columns ?? [] as c (c.id)}<option value={c.id}>{c.label}</option>{/each}</select><svg viewBox="0 0 12 12" aria-hidden="true"><path d="m2 4 4 4 4-4" /></svg></label>
          <label class="select"><select aria-label="Sort direction" bind:value={descending} onchange={()=>{pageOffset=0;}}><option value={false}>{SORT_LABELS[sortKind][0]}</option><option value={true}>{SORT_LABELS[sortKind][1]}</option></select><svg viewBox="0 0 12 12" aria-hidden="true"><path d="m2 4 4 4 4-4" /></svg></label></span>
        </div>
        {#each filters as f, i}
          <form class="tools filter" onsubmit={(e)=>{e.preventDefault();applyFilters();}} onchange={applyFilters}>
            <span class="lbl wide">{i ? 'And' : 'Where'}</span><span class="group">
            <label class="select"><select aria-label="Field" bind:value={f.column} onchange={()=>{f.op=kindOf(f.column).ops[0]; f.value=kindOf(f.column).editor==='check' ? 'true' : kindOf(f.column).editor==='select' ? columnOf(f.column)?.options[0] ?? '' : '';}}><option value="name">Name</option>{#each grid?.columns ?? [] as c (c.id)}<option value={c.id}>{c.label}</option>{/each}</select><svg viewBox="0 0 12 12" aria-hidden="true"><path d="m2 4 4 4 4-4" /></svg></label>
            <label class="select"><select aria-label="Condition" bind:value={f.op}>{#each kindOf(f.column).ops as op (op)}<option value={op}>{OP_LABELS[kindOf(f.column).sort]?.[op] ?? OP_LABELS.text[op]}</option>{/each}</select><svg viewBox="0 0 12 12" aria-hidden="true"><path d="m2 4 4 4 4-4" /></svg></label>
            {#if f.op !== 'blank' && kindOf(f.column).editor !== 'check'}
              {#if kindOf(f.column).editor === 'select' && columnOf(f.column)?.options.length}<label class="select"><select aria-label="Value" bind:value={f.value}>{#each columnOf(f.column)?.options ?? [] as o (o)}<option value={o}>{o}</option>{/each}</select><svg viewBox="0 0 12 12" aria-hidden="true"><path d="m2 4 4 4 4-4" /></svg></label>
              {:else}<input class="value" aria-label="Value" placeholder="Value" onclick={(e) => { if (e.currentTarget.type === 'date') try { e.currentTarget.showPicker(); } catch { /* the field opens by itself */ } }} type={kindOf(f.column).editor === 'date' ? 'date' : 'text'} inputmode={kindOf(f.column).editor === 'decimal' ? 'decimal' : undefined} bind:value={f.value} maxlength="400" />{/if}
            {/if}
            <button type="button" class="btn remove" aria-label="Remove filter" onclick={()=>removeFilter(i)}>×</button></span>
          </form>
        {/each}
        <div class="tools narrow originals"><button class="btn" onclick={()=>{tools=false;void inspectOriginals('column');}}>Original columns</button><button class="btn" onclick={()=>{tools=false;void inspectOriginals('person_fields');}}>Original People fields</button></div>
      </div>
      {#if editing}<CellDialog {...editing} close={()=>editing=undefined} save={(value)=>change({op:'cell',row:editing!.row,column:editing!.column.id,value})} />{/if}
      {#if typing}<ColumnDialog column={typing} close={()=>typing=undefined} save={(type,options)=>{filters=[];appliedFilters=[];return change({op:'column_type',table:active,column:typing!.id,type,options});}} />{/if}
      {#if grid}
        <div class="sheet"><table class="sh grid"><thead><tr><th>Name</th>{#each grid.columns as c (c.id)}<th>{#if data.writable && !c.typeFixed}<button class="colhead" title={`${COLUMN_KINDS[c.type].label} column`} aria-label={`Set type of ${c.label}`} onclick={()=>typing=c}>{c.label}</button>{:else}{c.label}{/if}{#if c.feed}&nbsp;<span class="lbl">(feed)</span>{/if}</th>{/each}<th>Projects</th><th>Linked to</th><th>{#if data.writable}<button class="btn" onclick={()=>begin('column')}>+ Column</button>{/if}</th></tr></thead>
          <tbody>{#each grid.rows as r (r.id)}<tr>
            <td><input aria-label="Name" size={Math.min(24,Math.max(3,r.name.length))} readonly={!data.writable} value={r.name} onchange={(e)=>change({op:'rename',row:r.id,name:e.currentTarget.value})} /></td>
            {#each grid.columns as c (c.id)}{@const locked=!data.writable || c.feed || (r.imported && c.fixed) || !!r.locked?.includes(c.id)}
              <td><TableCell column={c} value={r.cells[c.id] ?? ''} readonly={locked} save={(value)=>change({op:'cell',row:r.id,column:c.id,value})} open={()=>editing={row:r.id,name:r.name,column:c,value:r.cells[c.id] ?? '',readonly:locked}} /></td>{/each}
            <td>{#each r.projects as p (p.id)}<div>{p.name} {#if data.writable && !r.imported}<button class="btn" disabled={busy} aria-label={`Remove from ${p.name}`} onclick={()=>change({op:'unshare',row:r.id,project:p.id})}>×</button>{/if}</div>{/each}
              {#if data.writable && !r.imported}{#if projectRow === r.id}
                <form onsubmit={async(e)=>{e.preventDefault();if(await change({op:'project',row:r.id,project})) projectRow='';}}>
                  <label class="select"><select aria-label="Project to link" bind:value={project}><option value="">Choose project</option>{#each data.projects as p (p.id)}<option value={p.id}>{p.name}</option>{/each}</select><svg viewBox="0 0 12 12" aria-hidden="true"><path d="m2 4 4 4 4-4" /></svg></label>
                  <p>Project members will be able to see this row.</p><button class="btn" disabled={!project || busy}>Share row</button><button type="button" class="btn" onclick={()=>projectRow=''}>Cancel</button>
                </form>
              {:else}<button class="btn" onclick={()=>{projectRow=r.id;project='';}}>+ Project</button>{/if}{/if}
            </td><td>{#each r.links as l (l.id)}<span class="linked-row">{l.name}{l.color ? ` (${l.color})` : ''}</span>{/each}
              {#if data.writable}{#if linking === r.id}
                <form onsubmit={lookup}><input aria-label="Find row to link" bind:value={search} maxlength="120" /><button class="btn" disabled={search.trim().length<2}>Find</button><button class="btn" type="button" onclick={()=>startLink('')}>Cancel</button></form>
                {#if linkError}<p role="alert">{linkError}</p>{/if}
                {#if targets}{#each targets as target (target.id)}<button class="btn" disabled={busy} onclick={async()=>{if(await change({op:'link',from:r.id,to:target.id})) startLink('');}}>{target.name} · {target.table}</button>{:else}<p>No matching rows.</p>{/each}{/if}
              {:else}<button class="btn" onclick={()=>startLink(r.id)}>+ Link</button>{/if}{/if}
            </td><td>{#if r.imported}<button class="btn" aria-label="Original and attachments" onclick={()=>inspectOriginal(r.id)}>Original <span class="wide-text">and attachments</span></button>{/if}</td>
          </tr>{/each}</tbody>
        </table></div>
        <div class="tools foot">{#if data.writable}<button class="btn" onclick={()=>begin('row')}>+ Row</button>{/if}<span class="lbl">{grid.rows.length ? `${pageOffset+1} to ${pageOffset+grid.rows.length}` : 'No rows'}</span>{#if pageOffset>0}<button class="btn" onclick={()=>pageOffset-=200}>Previous</button>{/if}{#if grid.truncated}<button class="btn" onclick={()=>pageOffset+=200}>Next</button>{/if}</div>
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
  .sheet { overflow:auto; }.sheet .btn { white-space:nowrap; }.sheet :global(input) { width:auto; field-sizing:content; min-width:3ch; max-width:220px; text-overflow:ellipsis; border-color:transparent; background:transparent; }
  .sheet td:first-child :global(input) { max-width:260px; }
  .grid { width:auto; min-width:0; }
  .grid th, .grid td { padding-left:8px; padding-right:8px; }
  .linked-row { display:block; }
  .original { margin:0 16px 12px; padding:8px 12px; border:1px solid var(--rule); border-radius:6px; max-width:840px; }
  .original header { display:flex; justify-content:space-between; align-items:center; }
  .original pre { white-space:pre-wrap; overflow-wrap:anywhere; max-height:36vh; overflow:auto; }
  .shared-field { white-space:pre-wrap; overflow-wrap:anywhere; }
  .colhead { border:0; background:none; padding:0; font:inherit; color:inherit; text-transform:inherit; letter-spacing:inherit; border-bottom:1px dotted currentColor; }
  .sheet :global(input[type=checkbox]) { width:18px; min-width:18px; height:18px; min-height:18px; }
  .sheet :global(input:focus) { border-color:var(--rule); background:#fff; }
  .mtitle, .mbtn, .narrow { display:none; }
  /* Quiet controls: soft outline, one typeface, dark only for the primary or active one. */
  .pagehead .btn, .pagebody :global(.btn) { font:13px var(--ui); border-color:var(--rule); background:#fff; }
  .pagehead .btn:hover:not(:disabled), .pagebody :global(.btn:hover:not(:disabled)) { border-color:#8a8a84; }
  .pagehead .btn.dark, .pagebody :global(.btn.dark) { background:var(--ink); border-color:var(--ink); color:#fff; }
  .pagebody :global(.btn:disabled) { opacity:.45; }
  .tabs .btn:not(.dark), .originals .btn, .sheet .btn, .sortline > .btn { border-color:transparent; background:transparent; color:#66665f; }
  .tabs .btn:not(.dark):hover, .originals .btn:hover, .sheet .btn:hover, .sortline > .btn:hover:not(:disabled) { color:var(--ink); background:#ecece6; border-color:transparent; }
  .originals { gap:2px; }
  /* Sort and each filter read as one joined control. */
  .group { display:inline-flex; align-items:stretch; min-width:0; max-width:100%; background:#fff; border:1px solid var(--rule); border-radius:8px; }
  .group:focus-within { border-color:#8a8a84; }
  .group .select + .select, .group .value, .group .remove { border-left:1px solid var(--rule); }
  .group select, .group input { border:0; background:transparent; }
  .group input { border-radius:0; }
  .group .value { border-width:0 0 0 1px; }
  .pagebody .group .remove { border-width:0 0 0 1px; border-style:solid; border-color:var(--rule); border-radius:0 7px 7px 0; background:transparent; color:#66665f; }
  .filter { flex-wrap:nowrap; }
  .group input:focus, .group input:focus-visible { outline:none; }
  @media (max-width:720px) {
    .pagehead, .wide, .wide-text, .bar:not(.open) { display:none; }
    .narrow { display:flex; }
    .mtitle { display:block; flex:1; min-width:0; margin:0 4px 0 0; font-size:16px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
    .mbtn { display:inline-block; flex:none; min-height:32px; padding:0 10px; font:13px var(--ui); border:1px solid var(--rule); border-radius:6px; background:#fff; color:var(--ink); }
    .mbtn.on { background:var(--ink); border-color:var(--ink); color:#fff; }
    .pagebody { display:flex; flex-direction:column; overflow-x:hidden; }
    .pagebody > * { flex:none; min-width:0; }
    /* The grid is the only thing that scrolls sideways. */
    .pagebody > .sheet { flex:1 1 0; min-height:220px; overscroll-behavior:contain; }
    .tools { gap:6px; padding:4px 10px; }
    .tools > label { max-width:100%; min-width:0; }
    .select { max-width:100%; min-width:0; }
    input,select { font-size:16px; min-width:0; max-width:100%; min-height:32px; }
    .btn,select { min-height:32px; }
    .btn { padding:2px 9px; }
    .bar { padding:2px 0; }
    .sortline { flex-wrap:nowrap; }
    .sortline .wide { display:none; }
    .sortline > .btn { flex:none; white-space:nowrap; }
    .sortline .group { flex:0 1 auto; }
    .sortline .select { flex:0 1 auto; min-width:0; }
    .sortline select { width:100%; min-width:0; text-overflow:ellipsis; }
    .filter .group { flex:1; }
    /* Fixed shares, so a long column name can't squeeze the value box. */
    .filter .select { flex:1 1 0; min-width:0; }
    .filter .select:first-of-type { flex:0 0 34%; }
    .filter .select:nth-of-type(2) { flex:0 0 26%; }
    .filter .select:nth-of-type(2):last-of-type:not(:has(~ .value)) { flex:1 1 0; }
    .filter:has(input[type=date]) .select:first-of-type { flex-basis:28%; }
    .filter select { width:100%; padding-left:8px; padding-right:22px; text-overflow:ellipsis; }
    .filter .select svg { right:6px; }
    .filter .value { flex:1 1 0; width:0; min-width:64px; }
    .pagebody .filter .remove { flex:none; min-width:32px; padding:0; }
    .originals .btn { font-size:12px; }
    .original { margin:6px 10px; max-height:55%; overflow:auto; }
    .sh th { padding:5px 8px; }
    .sh td { padding:2px 8px; vertical-align:middle; }
    .grid td { white-space:nowrap; height:36px; }
    .grid tr > :first-child { max-width:140px; }
    .sheet :global(input) { max-width:120px; min-height:30px; padding:0; border:0; text-overflow:ellipsis; }
    .sheet :global(input[type=checkbox]) { min-width:18px; min-height:18px; }
    .grid th, .grid td { padding-left:6px; padding-right:6px; }
    .sheet td:first-child :global(input) { min-width:0; max-width:128px; font-weight:600; }
    .grid td > div { display:inline; margin-right:6px; }
    .grid td > form { white-space:normal; min-width:200px; }
    .sheet .btn { min-height:28px; min-width:28px; padding:0 8px; white-space:nowrap; }
    textarea { width:100%; box-sizing:border-box; }
    .tools > label:has(textarea) { width:100%; }
    .shared { table-layout:fixed; }
    .shared tr > :first-child { width:42%; max-width:none; overflow-wrap:anywhere; }
    .shared td { padding-top:6px; padding-bottom:6px; font-size:13px; }
    /* Project rows have no details button, so long values and link names wrap. */
    .shared td { overflow-wrap:anywhere; }
    .shared .linked-row { display:block; max-width:none; overflow:visible; white-space:normal; }
    .linked-row { display:inline-block; max-width:160px; margin-right:6px; overflow:hidden; text-overflow:ellipsis; vertical-align:middle; }
    .shared-field { font-size:13px; }
    .foot { border-top:1px solid var(--rule); padding-bottom:calc(4px + env(safe-area-inset-bottom)); }
  }
  @media (max-width:360px) {
    .filter select { padding-left:6px; padding-right:17px; }
    .filter .select svg { right:4px; width:10px; }
    .filter .select:first-of-type { flex-basis:26%; }
    .filter .select:nth-of-type(2) { flex-basis:30%; }
    .filter:has(input[type=date]) .select:first-of-type { flex-basis:22%; }
    .filter:has(input[type=date]) .select:nth-of-type(2) { flex-basis:28%; }
    /* No room for the calendar icon; tapping the box opens the picker. */
    .filter input[type=date] { padding-left:4px; padding-right:0; }
    .filter input[type=date]::-webkit-calendar-picker-indicator { display:none; }
  }
</style>
