<script lang="ts">
  import Shell from '#lib/components/Shell.svelte';
  import FeedPanel from '#lib/components/FeedPanel.svelte';
  import { send, newId } from '#lib/components/api';
  import { goto, invalidateAll } from '$app/navigation';
  import { page } from '$app/state';
  import { untrack } from 'svelte';
  import RowDialog from '#lib/components/RowDialog.svelte';
  import SqlPanel from '#lib/components/SqlPanel.svelte';
  import type { RowSource } from '#lib/accounts/tables';
  import { recordText } from '#lib/accounts/cellText';
  import TableCell from '#lib/components/TableCell.svelte';
  import CellDialog from '#lib/components/CellDialog.svelte';
  import ColumnDialog from '#lib/components/ColumnDialog.svelte';
  import { COLUMN_KINDS, KIND_IDS, OP_LABELS, type Kind, type Op } from '#lib/columnTypes';
  import { fileHref, short } from '#lib/components/cells/meta';
  import ViewDialog from '#lib/components/ViewDialog.svelte';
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
  type Grid = {columns:Column[]; rows:{id:string,name:string,cells:Record<string,string>,projects:{id:string,name:string}[],links:Link[],imported:boolean,own:boolean,source:RowSource|null,locked?:string[]}[]; truncated:boolean};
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
  let active = $state(''), filters = $state<Filter[]>([]), descending = $state(false), sortBy = $state('name');
  let grid = $state<Grid>(), error = $state(''), busy = $state(false), naming = $state<'table'|'column'|'row'|'note'|null>(null), label = $state(''), note = $state(''), projectRow = $state(''), project = $state(''), noteProject = $state('');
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
  /** An item's file is stored as an id and a name; show the two as one File column. */
  const oneFile = (g:Grid):Grid => ({...g, columns:g.columns.filter(c=>c.slug!=='file_id').map(c=>c.slug==='file_name' ? {...c,label:'File',typeFixed:true} : c)});
  type SharedRow = ProjectResult['rows'][number];
  const sharedFile = (r:SharedRow) => {
    const of = (label:string) => r.imported ? r.fields.find(f=>f.label===label)?.value : undefined;
    const fileId = of('File ID');
    return fileId ? {name:of('File name') || 'File',boardId:sharedProject,fileId} : undefined;
  };
  const blank = ():Filter => ({column:'name',op:'contains',value:''});
  // ?table= and ?project= are the address of a view.
  let scope = $state(''), pins = $state(false), opened = $state<string>(), picked = $state<string[]>([]), keep = $state(''), only = $state(''), filePicker = $state<HTMLInputElement>();
  $effect(() => {
    const wanted = page.url.searchParams.get('table'), project = page.url.searchParams.get('project') ?? '', row = page.url.searchParams.get('row') ?? '';
    untrack(() => {
      const table = data.tables.find(t=>t.slug===wanted) ?? data.tables.find(t=>t.id===active) ?? data.tables.find(t=>t.slug==='tasks') ?? data.tables[0];
      const next = data.projects.some(p=>p.id===project) ? project : '';
      // ?row= is a link to one row.
      if (table && (table.id!==active || next!==scope || row!==only)) { scope = next; pick(table.id); only = row; }
    });
  });
  function address() {
    const url = new URL(page.url.href);
    const slug = data.tables.find(t=>t.id===active)?.slug;
    if (slug) url.searchParams.set('table',slug);
    if (scope) url.searchParams.set('project',scope); else url.searchParams.delete('project');
    if (only) url.searchParams.set('row',only); else url.searchParams.delete('row');
    // A real navigation, so a later data reload keeps this address and view.
    void goto(url,{replace:true,reset:false});
  }
  function choose(id:string) { pick(id); address(); }
  function setScope(id:string) { scope = id; pick(active); address(); void refresh(); }
  const current = $derived(data.tables.find(t=>t.id===active)?.slug);
  const scoped = $derived(data.projects.find(p=>p.id===scope));
  // Said before anything is added, so nobody is surprised by who can see it.
  const destination = $derived(scoped
    ? `Adds to ${scoped.name}${scoped.others ? `, shared: ${scoped.others} other ${scoped.others===1 ? 'person' : 'people'} can see it` : ', only you'}.`
    : current==='tasks' ? 'Adds a task only you can see.'
    : data.ownProject ? `Adds to ${data.ownProject.name}, only you.` : 'Every project you own is shared. Choose one first.');
  const openedRow = $derived(grid?.rows.find(r=>r.id===opened));
  $effect(() => { if (!picked.includes(keep)) keep = picked[0] ?? ''; });
  async function act(work:()=>Promise<unknown>) {
    error=''; busy=true;
    try { await work(); await refresh(); } catch (e) { error=(e as Error).message; }
    finally { busy=false; }
  }
  const newProject = () => {
    const name = prompt('Project name')?.trim();
    if (!name) return;
    void act(async()=>{ const made = await send('POST','/api/boards',{name}) as {id:string}; await invalidateAll(); setScope(made.id); });
  };
  const syncGithub = () => act(()=>send('POST',`/api/boards/${encodeURIComponent(scope)}/github`));
  // With a project chosen, a merge stays inside it. Without one it reaches every project, so say which.
  const mergePicked = () => void act(async()=>{
    const names = [...picked], into = keep, board = scope || undefined;
    let reach = `Only contacts in ${scoped?.name} change.`;
    if (!board) {
      const found = await send('POST','/api/people/merge',{names,preview:true}) as {cards:number;projects:string[]};
      reach = `This changes ${found.cards} contact cards in every project that has these names, shared ones included: ${found.projects.join(', ')}. Your tasks and People values that use these names change too.`;
    }
    if (!confirm(`Merge ${names.join(', ')} into "${into}"?\n\n${reach}`)) return;
    await send('POST','/api/people/merge',{names,keep:into,board}); picked=[];
  });
  const mergeDuplicates = () => {
    const where = scoped ? `in ${scoped.name}` : 'in every project you belong to, shared ones included';
    if (confirm(`Merge contact cards that share a name ${where}? Each project keeps one card per name.`)) void act(()=>send('POST','/api/people/merge',{board:scope || undefined}));
  };
  /** Each file becomes an Items row, in the chosen project or the default one. */
  function upload(files:FileList|null) {
    const board = scope;
    if (!files?.length) return;
    if (!board) { error='Choose a project for the file first.'; return; }
    // Copied now: the input is cleared as soon as this returns.
    const chosen=[...files];
    void act(async()=>{
      // Asked with the membership as it is now, not as it was when the page loaded.
      const now = (await send('GET','/api/boards') as {id:string;name:string;members:number}[]).find(b=>b.id===board);
      if (!now) throw new Error('That project is no longer available.');
      const who = now.members>1 ? `shared: ${now.members-1} other ${now.members===2 ? 'person' : 'people'} can see it` : 'only you';
      if (!confirm(`Upload ${chosen.length} ${chosen.length===1 ? 'file' : 'files'} to ${now.name} (${who})?`)) return;
      for (const f of chosen) {
        const body = new FormData(); body.append('file',f);
        const res = await fetch(`/api/files?board=${encodeURIComponent(board)}`,{method:'POST',body});
        if (!res.ok) throw new Error(res.status===413 ? `${f.name} is too large.` : `Couldn't upload ${f.name}.`);
        const meta = await res.json() as {id:string;name:string;mime:string};
        const photo = meta.mime.startsWith('image/');
        await send('POST',`/api/items?board=${encodeURIComponent(board)}`,{id:newId(),kind:photo ? 'photo' : 'file',x:0,y:0,w:220,h:180,
          text:meta.name,fileId:meta.id,fileName:meta.name,mime:meta.mime});
      }
    });
  }
  async function refresh() {
    if (!active) return;
    const seqNow = ++seq;
    try {
      const fresh = await send('POST','/api/tables-draft',{query:{table:active, filters, sortBy, descending, offset:pageOffset, project:scope || undefined, pins, row:only || undefined}}) as Grid;
      if (seqNow === seq) grid = current==='items' ? oneFile(fresh) : fresh;
    } catch (e) { if (seqNow === seq) error = (e as Error).message; }
  }
  $effect(() => { if (active) void refresh(); });
  async function change(input: Record<string,unknown>) {
    error = ''; busy = true;
    try {
      const result = await send('POST','/api/tables-draft',input) as {id:string,table?:string};
      if (input.op === 'table') { await invalidateAll(); choose(result.id); }
      else if (input.op === 'quick_note' && result.table) { await invalidateAll(); choose(result.table); await refresh(); }
      else await refresh();
      return true;
    } catch (e) { error = (e as Error).message; return false; }
    finally { busy = false; }
  }
  function pick(id:string) { querying=false; only=''; opened=undefined; picked=[]; feeds=false; editing=undefined; typing=undefined; void openProject(''); startLink(''); active = id; pageOffset=0; grid = undefined; filters = []; viewing = undefined; descending = false; sortBy = 'name'; error = ''; }
  // The dialog that is open: a filter (its place in the list, or the end for a new one) or the sort.
  let viewing = $state<number|'sort'>();
  const columnName = (id:string) => id==='name' ? 'Name' : columnOf(id)?.label ?? 'Column';
  function chipText(f:Filter) {
    const kind = kindOf(f.column), op = OP_LABELS[kind.sort]?.[f.op] ?? OP_LABELS.text[f.op];
    if (f.op==='blank' || kind.editor==='check') return op;
    const value = kind.editor==='date' ? new Date(`${f.value}T00:00:00`).toLocaleDateString('en-US',{month:'short',day:'numeric'}) : f.value;
    return `${op} ${value}`;
  }
  function saveView(next:Filter | {column:string;descending:boolean}) {
    pageOffset=0;
    if (!('op' in next)) { sortBy=next.column; descending=next.descending; return; }
    filters = typeof viewing==='number' && viewing<filters.length ? filters.map((f,i)=>i===viewing ? next : f) : [...filters,next];
  }
  function removeFilter(i:number) { pageOffset=0; filters = filters.filter((_,n)=>i!==n); }
  function begin(kind:typeof naming) { if (kind==='row') void invalidateAll(); naming = kind; label = ''; newType = 'text'; newOptions = ''; note = ''; noteProject = ''; }
  // Phones: tables live in the sidebar drawer, filters and sort behind one button.
  let tools = $state(false), feeds = $state(false), querying = $state(false);
  const title = $derived(sharedProject ? (data.projects.find(p=>p.id===sharedProject)?.name ?? 'Project') : (data.tables.find(t=>t.id===active)?.label ?? 'Tables'));
  const mobileNav = $derived([
    {label:'Tables', items:[
      ...data.tables.map(t=>({id:t.id, label:t.label, on:!sharedProject && active===t.id, run:()=>choose(t.id)})),
      ...(data.writable ? [{id:'new', label:'+ New table', ghost:true, run:()=>begin('table')}] : []),
      ...(data.writable && active && !sharedProject ? [{id:'feeds', label:'Data feeds', ghost:true, run:()=>{feeds=true;tools=false;}}] : []),
      ...(active && !sharedProject ? [{id:'sql', label:'SQL', ghost:true, run:()=>{querying=true;tools=false;}}] : []),
      {id:'original-columns', label:'Original columns', ghost:true, run:()=>void inspectOriginals('column')},
      {id:'original-people', label:'Original People fields', ghost:true, run:()=>void inspectOriginals('person_fields')},
    ]},
    {label:'Project filter', items:[{id:'all-projects', label:'All projects', on:!scope, run:()=>setScope('')},
      ...data.projects.map(p=>({id:`project-${p.id}`, label:p.name, on:scope===p.id, run:()=>setScope(p.id)}))]},
  ]);
  async function commit() {
    if (naming === 'note' && note.trim()) {
      if (await change({op:'quick_note',name:note.trim().split('\n')[0].slice(0,70),note,project:noteProject||undefined})) begin(null);
      return;
    }
    if (!naming || !label.trim()) return;
    const fields = naming === 'row' ? {op:'add',name:label,table:active,project:scope || undefined} : naming === 'column' ? {op:'column',label,table:active,type:newType,options:splitOptions(newOptions)} : {op:naming,label,table:active};
    if (await change(fields)) begin(null);
  }
</script>
{#snippet fileChip(f:{name:string;boardId:string;fileId:string})}
  <a class="sh-chip" href={fileHref(f)} title={f.name} target="_blank" rel="noopener noreferrer">⎙ {short(f.name,28)}</a>
{/snippet}
{#snippet mobileBar()}
  <h1 class="mtitle">{title}</h1>
  {#if data.writable}<button class="mbtn" onclick={()=>begin('note')}>+ Note</button>{:else}<span class="lbl">Read-only</span>{/if}
  {#if !sharedProject && active && !querying}<button class="mbtn" class:on={tools} aria-expanded={tools} aria-controls="table-tools" onclick={()=>tools=!tools}>Filter{filters.length ? ` (${filters.length})` : ''}</button>{/if}
{/snippet}
<Shell {mobileBar} {mobileNav}>
  <header class="pagehead"><h1>{title}</h1><div class="head-actions">{#if data.writable}<button class="btn" onclick={()=>begin('note')}>+ Quick note</button><button class="btn dark" onclick={()=>begin('table')}>+ New table</button>{:else}<span class="lbl">Read-only</span>{/if}</div></header>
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
    {#if data.tables.length}<div class="tabs wide" aria-label="Tables">{#each data.tables as t (t.id)}<button class="btn" class:dark={active===t.id} onclick={()=>choose(t.id)}>{t.label}</button>{/each}</div>{/if}
    {#if !querying}
    <div class="tools projectbar">
      <label class="select"><select aria-label="Project" value={scope} onchange={(e)=>setScope(e.currentTarget.value)}><option value="">All projects</option>{#each data.projects as p (p.id)}<option value={p.id}>{p.name}</option>{/each}</select><svg viewBox="0 0 12 12" aria-hidden="true"><path d="m2 4 4 4 4-4" /></svg></label>
      {#if scoped}
        <a class="btn" href={`/b/${encodeURIComponent(scoped.id)}/share`}>Project settings</a>
        {#if scoped.github}<button class="btn" disabled={busy} onclick={syncGithub}>Sync GitHub</button>{/if}
        <button class="btn" aria-pressed={!!sharedProject} onclick={()=>openProject(sharedProject ? '' : scope)}>{sharedProject ? 'Back to table' : 'All shared rows'}</button>
      {/if}
      {#if data.writable}<button class="btn" onclick={newProject}>+ Project</button>{/if}
      {#if !sharedProject}
        {#if current==='items'}
          <button class="btn" aria-pressed={pins} class:dark={pins} onclick={()=>{pins=!pins;pageOffset=0;void refresh();}}>GitHub links</button>
          {#if data.writable}<button class="btn" disabled={busy || !scope} title={scope ? undefined : 'Choose a project to add files'} onclick={()=>filePicker?.click()}>+ File</button>{/if}
        {:else if current==='people' && data.writable}
          {#if picked.length>1}
            <span>Merge {picked.length} into</span>
            <label class="select"><select aria-label="Name to keep" bind:value={keep}>{#each picked as n (n)}<option value={n}>{n}</option>{/each}</select><svg viewBox="0 0 12 12" aria-hidden="true"><path d="m2 4 4 4 4-4" /></svg></label>
            <button class="btn dark" disabled={busy} onclick={mergePicked}>Merge</button><button class="btn" onclick={()=>picked=[]}>Cancel</button>
          {:else}<button class="btn" disabled={busy} onclick={mergeDuplicates}>Merge duplicates</button>{/if}
        {/if}
      {/if}
      {#if current==='items' && data.writable && !sharedProject}<span class="lbl">{scope ? `Files: ${destination}` : 'Choose a project to add files.'}</span>{/if}
      <input type="file" multiple hidden bind:this={filePicker} onchange={(e)=>{upload(e.currentTarget.files);e.currentTarget.value='';}} />
    </div>
    {/if}
    {#if naming}<form class="tools" onsubmit={(e)=>{e.preventDefault();void commit();}}>
      {#if naming === 'note'}
        <label>Quick note<textarea rows="4" maxlength="10000" bind:value={note} placeholder="Type or use your keyboard microphone"></textarea></label>
        {#if data.projects.length}
          <label class="select"><select aria-label="Quick note project" bind:value={noteProject}><option value="">No project (private)</option>{#each data.projects as p (p.id)}<option value={p.id}>{p.name}</option>{/each}</select><svg viewBox="0 0 12 12" aria-hidden="true"><path d="m2 4 4 4 4-4" /></svg></label>
          {#if noteProject}<p>Project members will be able to see this note.</p>{/if}
        {/if}
      {:else}{#if naming === 'row' && (current==='people' || current==='items' || current==='tasks')}<span class="lbl">{destination}</span>{/if}<input aria-label={`${naming} name`} placeholder={naming === 'row' ? 'Name' : `${naming} name`} bind:value={label} />{/if}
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
          <tbody>{#each projectResult.rows as r (r.id)}{@const file=sharedFile(r)}<tr><td>{r.name}</td><td>
            {#if file}<div class="shared-field"><b>File</b>: {@render fileChip(file)}</div>{/if}
            {#each r.fields.filter(f=>!file || (f.label!=='File ID' && f.label!=='File name')) as f}<div class="shared-field"><b>{f.label}</b>: {f.value}</div>{/each}
            {#each r.links as l (l.id)}<div class="linked-row">Linked to {l.name}{l.color ? ` (${l.color})` : ''}</div>{/each}
            {#if r.imported}<button class="btn" onclick={()=>inspectOriginal(r.id)}>Original and attachments</button>{/if}
          </td></tr>{/each}</tbody></table></div>
          <div class="tools">{#if projectOffset>0}<button class="btn" onclick={()=>openProject(sharedProject,projectOffset-100)}>Previous</button>{/if}{#if projectResult.truncated}<button class="btn" onclick={()=>openProject(sharedProject,projectOffset+100)}>Next</button>{/if}</div>
        {:else}<p class="tools">No rows are shared with this project yet.</p>{/if}
      {:else}<p class="tools" role="status">Loading project</p>{/if}
    {:else if active && querying && current}
      <SqlPanel table={current} close={()=>querying=false} />
    {:else if active}
      {#if only}<div class="tools"><span class="lbl">Showing one linked row</span><button class="btn" onclick={()=>{only='';address();}}>Show all</button></div>{/if}
      <div class="bar" class:open={tools} id="table-tools">
        <div class="fchips"><b class="wide">Filters</b><button class="btn wide" onclick={()=>querying=true}>Edit SQL</button>
          <button class="fchip add" onclick={()=>viewing=filters.length} disabled={filters.length>=8}>+ Filter</button>
          <button class="fchip" aria-label={`Sort by ${columnName(sortBy)}`} onclick={()=>viewing='sort'}><span aria-hidden="true">{descending ? '↓' : '↑'}</span><span class="name">{columnName(sortBy)}</span></button>
          {#each filters as f, i}
            <span class="fchip filter"><button onclick={()=>viewing=i}><span class="name">{columnName(f.column)}</span><span class="rest">{chipText(f)}</span></button><button class="x" aria-label={`Remove filter on ${columnName(f.column)}`} onclick={()=>removeFilter(i)}>×</button></span>
          {/each}
        </div>
      </div>
      {#if viewing !== undefined && grid}<ViewDialog columns={grid.columns} close={()=>viewing=undefined} save={saveView}
        filter={viewing==='sort' ? undefined : filters[viewing] ?? blank()} sort={viewing==='sort' ? {column:sortBy,descending} : undefined}
        remove={typeof viewing==='number' && viewing<filters.length ? ()=>removeFilter(viewing as number) : undefined} />{/if}
      {#if editing}<CellDialog {...editing} close={()=>editing=undefined} save={(value)=>change({op:'cell',row:editing!.row,column:editing!.column.id,value})} />{/if}
      {#if typing}<ColumnDialog column={typing} close={()=>typing=undefined} save={(type,options)=>{filters=[];return change({op:'column_type',table:active,column:typing!.id,type,options});}} />{/if}
      {#if openedRow}{#key openedRow.id}<RowDialog name={openedRow.name} source={openedRow.source} deletable={data.writable && (openedRow.imported || openedRow.own)} writable={data.writable}
        close={()=>opened=undefined} remove={()=>change({op:'delete',row:openedRow!.id})} changed={refresh} />{/key}{/if}
      {#if grid}
        <div class="sheet"><table class="sh grid"><thead><tr><th>Name</th>{#each grid.columns as c (c.id)}<th>{#if data.writable && !c.typeFixed}<button class="colhead" title={`${COLUMN_KINDS[c.type].label} column`} aria-label={`Set type of ${c.label}`} onclick={()=>typing=c}>{c.label}</button>{:else}{c.label}{/if}{#if c.feed}&nbsp;<span class="lbl">(feed)</span>{/if}</th>{/each}<th>Projects</th><th>Linked to</th><th>{#if data.writable}<button class="btn" onclick={()=>begin('column')}>+ Column</button>{/if}</th></tr></thead>
          <tbody>{#each grid.rows as r (r.id)}<tr>
            <td class="namecell"><span class="nameline">{#if current==='people' && data.writable}<input type="checkbox" aria-label={`Select ${r.name}`} value={r.name} bind:group={picked} />{/if}<input aria-label="Name" size={Math.min(24,Math.max(3,r.name.length))} readonly={!data.writable} value={r.name} onchange={(e)=>change({op:'rename',row:r.id,name:e.currentTarget.value})} /><button class="btn" aria-label={`Open ${r.name}`} title="Open" onclick={()=>opened=r.id}>{r.source?.fileId ? '⎙' : '⤢'}</button></span></td>
            {#each grid.columns as c (c.id)}{@const locked=!data.writable || c.feed || (r.imported && c.fixed) || !!r.locked?.includes(c.id)}
              <td>{#if current==='items' && c.slug==='file_name' && r.source?.board && r.source.fileId}{@render fileChip({name:r.source.fileName || 'File',boardId:r.source.board,fileId:r.source.fileId})}{:else}<TableCell column={c} value={r.cells[c.id] ?? ''} readonly={locked} save={(value)=>change({op:'cell',row:r.id,column:c.id,value})} open={()=>{if (data.writable && r.source?.family==='task' && (c.slug==='people' || (c.fixed && c.slug.startsWith('legacy_')))) opened=r.id; else editing={row:r.id,name:r.name,column:c,value:r.cells[c.id] ?? '',readonly:locked};}} />{/if}</td>{/each}
            <td>{#each r.projects as p (p.id)}<div>{p.name} {#if data.writable && !r.imported}<button class="btn" disabled={busy} aria-label={`Remove from ${p.name}`} onclick={()=>change({op:'unshare',row:r.id,project:p.id})}>×</button>{/if}</div>{/each}
              {#if data.writable && !r.imported}{#if projectRow === r.id}
                <form onsubmit={async(e)=>{e.preventDefault();if(await change({op:'project',row:r.id,project})) projectRow='';}}>
                  <label class="select"><select aria-label="Project to link" bind:value={project}><option value="">Choose project</option>{#each data.projects as p (p.id)}<option value={p.id}>{p.name}</option>{/each}</select><svg viewBox="0 0 12 12" aria-hidden="true"><path d="m2 4 4 4 4-4" /></svg></label>
                  <p>Project members will be able to see this row.</p><button class="btn" disabled={!project || busy}>Share row</button><button type="button" class="btn" onclick={()=>projectRow=''}>Cancel</button>
                </form>
              {:else}<button class="btn" onclick={()=>{projectRow=r.id;project='';}}>+ Project</button>{/if}{/if}
            </td><td>{#each r.links as l (l.id)}<span class="linked-row">{l.name}{l.color ? ` (${l.color})` : ''}{#if data.writable}<button class="btn" disabled={busy} aria-label={`Unlink ${l.name}`} onclick={()=>change({op:'unlink',row:r.id,link:l.id})}>×</button>{/if}</span>{/each}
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
  .namecell { white-space:nowrap; }
  .nameline { display:flex; align-items:center; gap:4px; }
  .nameline > :global(*) { flex:none; }
  .sheet .nameline > :global(input:not([type=checkbox])) { flex:0 1 auto; min-width:0; }
  @media (max-width:720px) { .projectbar { flex-wrap:nowrap; overflow-x:auto; scrollbar-width:none; } .projectbar > * { flex:none; } }
  .original { margin:0 16px 12px; padding:8px 12px; border:1px solid var(--rule); border-radius:6px; max-width:840px; }
  .original header { display:flex; justify-content:space-between; align-items:center; }
  .original pre { white-space:pre-wrap; overflow-wrap:anywhere; max-height:36vh; overflow:auto; }
  .shared-field { white-space:pre-wrap; overflow-wrap:anywhere; }
  .colhead { border:0; background:none; padding:0; font:inherit; color:inherit; text-transform:inherit; letter-spacing:inherit; border-bottom:1px dotted currentColor; }
  .sheet :global(input[type=checkbox]) { width:18px; min-width:18px; height:18px; min-height:18px; }
  .sheet :global(input:focus) { border-color:var(--rule); background:#fff; }
  /* Quiet controls: soft outline, one typeface, dark only for the primary or active one. */
  .pagehead .btn, .pagebody :global(.btn) { font:13px var(--ui); border-color:var(--rule); background:#fff; }
  .pagehead .btn:hover:not(:disabled), .pagebody :global(.btn:hover:not(:disabled)) { border-color:#8a8a84; }
  .pagehead .btn.dark, .pagebody :global(.btn.dark) { background:var(--ink); border-color:var(--ink); color:#fff; }
  .pagebody :global(.btn:disabled) { opacity:.45; }
  .tabs .btn:not(.dark), .originals .btn, .sheet .btn, .fchips > .btn { border-color:transparent; background:transparent; color:#66665f; }
  .tabs .btn:not(.dark):hover, .originals .btn:hover, .sheet .btn:hover, .fchips > .btn:hover:not(:disabled) { color:var(--ink); background:#ecece6; border-color:transparent; }
  .originals { gap:2px; }
  /* Sort and each filter are one small chip; editing happens in a dialog. */
  .fchips { display:flex; align-items:center; flex-wrap:wrap; gap:6px; padding:4px 16px; }
  .fchip { display:inline-flex; align-items:center; flex:none; gap:4px; min-height:30px; padding:0 10px; font:13px var(--ui); color:var(--ink); background:#fff; border:1px solid var(--rule); border-radius:15px; white-space:nowrap; cursor:pointer; }
  .fchip:disabled { opacity:.45; }
  .fchip.add { border-color:transparent; background:transparent; color:#66665f; padding:0 6px; }
  .fchip.filter { padding:0; gap:0; cursor:default; }
  .fchip.filter button { display:inline-flex; align-items:center; gap:4px; min-height:28px; padding:0 2px 0 10px; border:0; background:none; font:inherit; color:inherit; cursor:pointer; }
  .fchip.filter .x { padding:0 9px 0 6px; color:#888; }
  .fchip .name, .fchip .rest { display:inline-block; overflow:hidden; text-overflow:ellipsis; max-width:120px; }
  .rest { font-weight:600; }
  .mtitle, .mbtn { display:none; }
  @media (max-width:720px) {
    .pagehead, .wide, .wide-text, .bar:not(.open) { display:none; }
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
    /* One row however many filters are on; it scrolls sideways. */
    .fchips { flex-wrap:nowrap; overflow-x:auto; padding:4px 10px; scrollbar-width:none; }
    .fchips .wide { display:none; }
    .fchip .name { max-width:76px; }
    .fchip { padding:0 8px; }
    .fchip.filter { padding:0; }
    .fchip.filter button:first-child { padding-left:8px; }
    .colhead { display:inline-block; max-width:120px; overflow:hidden; text-overflow:ellipsis; vertical-align:bottom; text-align:left; }
    .originals .btn { font-size:12px; }
    .original { margin:6px 10px; max-height:55%; overflow:auto; }
    .sh th { padding:5px 8px; }
    .sh td { padding:2px 8px; vertical-align:middle; }
    .grid td { white-space:nowrap; height:36px; }
    .grid tr > :first-child { max-width:140px; }
    .nameline { max-width:128px; }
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
</style>
