<script lang="ts">
  import type { Column, FieldValue, FileValue } from "#lib/sheets";
  import { fileHref, ghHref, short, type CellCtx } from "./meta";

  // One editable value of a custom column, for any of the 16 types.
  // `onchange` gets the new value, or null to clear it.
  let {
    col,
    value,
    ctx,
    recId = "",
    recBoard = null,
    onchange,
    onaddoption,
  }: {
    col: Column;
    value: FieldValue | undefined;
    ctx: CellCtx;
    recId?: string;
    /** The board the record is on, to mark cross-board links. */
    recBoard?: string | null;
    onchange: (v: FieldValue | null) => void;
    /** Adds a choice to a Choice/Tags column. */
    onaddoption?: (opt: string) => void;
  } = $props();

  let err = $state("");
  let busy = $state(false);

  const str = $derived(value == null || typeof value === "object" ? "" : String(value));
  const list = $derived(Array.isArray(value) ? value : []);
  const file = $derived(value && typeof value === "object" && !Array.isArray(value) ? (value as FileValue) : null);
  const host = (u: string) => u.replace(/^https?:\/\/(www\.)?/, "").split("/")[0];
  const href = (u: string) => (/^https?:\/\//i.test(u) ? u : `https://${u}`);

  function setText(raw: string) {
    const v = raw.trim();
    if (v === str) return;
    onchange(v || null);
  }
  function setNumber(raw: string) {
    const n = raw === "" ? null : Number(raw);
    if (n !== null && !Number.isFinite(n)) return;
    onchange(n);
  }
  function addTo(v: string) {
    if (!v) return;
    if (v === "\u0000new") {
      const o = prompt("New choice")?.trim();
      if (!o) return;
      onaddoption?.(o);
      v = o;
    }
    if (col.type === "select") return onchange(v);
    if (!list.includes(v)) onchange([...list, v]);
  }
  const remove = (v: string) => {
    const next = list.filter((x) => x !== v);
    onchange(next.length ? next : null);
  };

  function setGithub(raw: string) {
    const v = raw.trim();
    if (!v) return;
    if (!ghHref(v)) {
      err = "Use owner/repo#123";
      return;
    }
    err = "";
    onchange(v);
  }

  async function upload(f: File | undefined) {
    const board = ctx.uploadBoard;
    if (!f || !board) return;
    busy = true;
    err = "";
    try {
      const fd = new FormData();
      fd.append("file", f);
      const res = await fetch(`/api/files?board=${encodeURIComponent(board)}`, { method: "POST", body: fd });
      if (!res.ok) throw new Error(res.status === 413 ? "Too large" : "Upload failed");
      const meta = (await res.json()) as { id: string; name: string };
      onchange({ name: meta.name, boardId: board, fileId: meta.id });
    } catch (e) {
      err = e instanceof Error ? e.message : "Upload failed";
    } finally {
      busy = false;
    }
  }

  const itemById = $derived(new Map(ctx.items.map((i) => [i.id, i])));
  const boardName = (id: string) => ctx.boards.find((b) => b.id === id)?.name ?? "";
  const pct = $derived(col.type === "rollup" && recId ? (ctx.rollup?.(recId) ?? null) : null);
</script>

<div class="cell t-{col.type}">
  {#if col.type === "select"}
    <select class:empty={!str} value={str} onchange={(e) => { const v = e.currentTarget.value; e.currentTarget.value = str; if (v) addTo(v); else onchange(null); }}>
      <option value="">—</option>
      {#each col.options as o (o)}<option value={o}>{o}</option>{/each}
      {#if onaddoption}<option value={"\u0000new"}>+ new…</option>{/if}
    </select>
  {:else if col.type === "multi"}
    {#each list as o (o)}<span class="ct">{o}<button class="rm" title="Remove" onclick={() => remove(o)}>×</button></span>{/each}
    <select class="adder" value="" onchange={(e) => { addTo(e.currentTarget.value); e.currentTarget.value = ""; }}>
      <option value="">+</option>
      {#each col.options.filter((o) => !list.includes(o)) as o (o)}<option value={o}>{o}</option>{/each}
      {#if onaddoption}<option value={"\u0000new"}>+ new…</option>{/if}
    </select>
  {:else if col.type === "contact"}
    <select class:empty={!str} class:has={!!str} value={str} onchange={(e) => onchange(e.currentTarget.value || null)}>
      <option value="">—</option>
      {#if str && !ctx.people.includes(str)}<option value={str}>{str}</option>{/if}
      {#each ctx.people as p (p)}<option value={p}>{p}</option>{/each}
    </select>
  {:else if col.type === "date"}
    <input type="date" class:empty={!str} value={str} onchange={(e) => onchange(e.currentTarget.value || null)} />
  {:else if col.type === "check"}
    <input type="checkbox" checked={value === true} onchange={(e) => onchange(e.currentTarget.checked || null)} />
  {:else if col.type === "number" || col.type === "money"}
    {#if col.type === "money"}<span class="k">$</span>{/if}
    <input type="number" class="num" value={str} onchange={(e) => setNumber(e.currentTarget.value)} />
  {:else if col.type === "long"}
    <textarea rows="1" value={str} placeholder="…" onchange={(e) => setText(e.currentTarget.value)}></textarea>
  {:else if col.type === "phone"}
    <input type="tel" value={str} placeholder="add phone" onchange={(e) => setText(e.currentTarget.value)} />
    {#if str}<a class="act" href="tel:{str}" title="Call">☎</a><a class="act" href="sms:{str}" title="Text">✉</a>{/if}
  {:else if col.type === "email"}
    <input type="email" value={str} placeholder="add email" onchange={(e) => setText(e.currentTarget.value)} />
    {#if str}<a class="act" href="mailto:{str}" title="Write">@</a>{/if}
  {:else if col.type === "url"}
    {#if str}
      <a class="act" href={href(str)} target="_blank" rel="noopener noreferrer">↗ {host(str)}</a><button class="rm" title="Remove" onclick={() => onchange(null)}>×</button>
    {:else}
      <input type="url" placeholder="paste a link" onchange={(e) => setText(e.currentTarget.value)} />
    {/if}
  {:else if col.type === "file"}
    {#if file}
      {@const h = fileHref(file)}
      <span class="cc">{#if h}<a href={h} target="_blank" rel="noopener">⎙ {short(file.name, 24)}</a>{:else}⎙ {short(file.name, 24)}{/if}<button class="rm" title="Remove" onclick={() => onchange(null)}>×</button></span>
    {:else if ctx.uploadBoard}
      <label class="cc ghost">{busy ? "Uploading…" : "Attach"}<input type="file" hidden disabled={busy} onchange={(e) => upload(e.currentTarget.files?.[0])} /></label>
    {:else}
      <span class="k">—</span>
    {/if}
  {:else if col.type === "github"}
    {#if str}
      <a class="cc" href={ghHref(str)} target="_blank" rel="noopener noreferrer" title={str}>⎇ #{str.split("#")[1]}</a><button class="rm" title="Remove" onclick={() => onchange(null)}>×</button>
    {:else}
      <input placeholder="owner/repo#123" onchange={(e) => setGithub(e.currentTarget.value)} />
    {/if}
  {:else if col.type === "relation"}
    {#each list as id (id)}
      {@const it = itemById.get(id)}
      <span class="cc rel">⌁ {it ? short(it.label, 20) : "?"}{#if it && recBoard && it.boardId !== recBoard}<span class="k"> {boardName(it.boardId)}</span>{/if}<button class="rm" title="Unlink" onclick={() => remove(id)}>×</button></span>
    {/each}
    <select class="adder" value="" onchange={(e) => { addTo(e.currentTarget.value); e.currentTarget.value = ""; }}>
      <option value="">+ link</option>
      {#each ctx.boards as b (b.id)}
        {@const opts = ctx.items.filter((i) => i.boardId === b.id && i.id !== recId && !list.includes(i.id))}
        {#if opts.length}
          <optgroup label={b.name}>
            {#each opts as i (i.id)}<option value={i.id}>{short(i.label, 40)}</option>{/each}
          </optgroup>
        {/if}
      {/each}
    </select>
  {:else if col.type === "rollup"}
    {#if pct == null}<span class="k">—</span>{:else}<span class="meter"><i style:width="{pct}%"></i></span><span class="k">{pct}%</span>{/if}
  {:else}
    <input value={str} placeholder="" onchange={(e) => setText(e.currentTarget.value)} />
  {/if}
  {#if err}<span class="err">{err}</span>{/if}
</div>

<style>
  .cell { display: flex; flex-wrap: wrap; align-items: center; gap: 3px; min-width: 90px; font-size: 13px; }
  .t-relation, .t-multi, .t-github { min-width: 150px; }
  .t-long { min-width: 200px; }
  input, select, textarea { font: inherit; color: inherit; border: 0; border-bottom: 1px solid transparent; background: none; padding: 0; max-width: 150px; outline: none; }
  input:hover, select:hover, textarea:hover, input:focus, select:focus, textarea:focus { border-bottom-color: var(--ink); }
  input::placeholder, textarea::placeholder { color: #bbb; }
  textarea { width: 100%; max-width: none; resize: vertical; field-sizing: content; min-height: 1.4em; font-size: 12.5px; color: #444; }
  .empty { color: #bbb; }
  input[type="date"].empty { opacity: 0.25; }
  input[type="date"].empty:hover, input[type="date"].empty:focus { opacity: 1; }
  .num { width: 72px; }
  select.has { font-weight: 600; }
  select.adder { color: #888; font-size: 12px; max-width: 64px; }
  .k { font: 10px var(--mono); text-transform: uppercase; color: #888; }
  .cc { display: inline-flex; align-items: center; font: 11px var(--mono); border: 1px solid var(--rule); border-radius: 99px; padding: 0 7px; white-space: nowrap; color: inherit; text-decoration: none; background: #fff; }
  .cc a { color: inherit; text-decoration: none; }
  .cc.rel { background: #eef4ff; border-color: #c9dafc; }
  .cc.ghost { color: #888; border-style: dashed; cursor: pointer; }
  .ct { display: inline-flex; align-items: center; font: 11px var(--mono); padding: 1px 6px; border-radius: 4px; background: #eee; }
  .act { color: var(--ink); text-decoration: none; font: 12px var(--mono); border: 1px solid var(--rule); border-radius: 4px; padding: 0 4px; }
  .rm { margin-left: 3px; color: #888; font-size: 11px; background: none; border: 0; padding: 0; cursor: pointer; }
  .rm:hover { color: #c4302b; }
  .meter { display: inline-block; width: 70px; height: 3px; background: var(--rule); margin-right: 6px; }
  .meter i { display: block; height: 100%; background: var(--ink); }
  .err { flex-basis: 100%; color: #c4302b; font: 10px var(--mono); }
</style>
