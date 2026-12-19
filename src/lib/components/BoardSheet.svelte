<script lang="ts">
  import type { Item, Link } from "#lib/types";
  import type { Column, FieldValue, Scope, Task } from "#lib/sheets";
  import Cell from "./cells/Cell.svelte";
  import ColumnHead from "./cells/ColumnHead.svelte";
  import AddColumn from "./cells/AddColumn.svelte";
  import SortBtn from "./SortBtn.svelte";
  import { itemLabel, short, type CellCtx } from "./cells/meta";
  import { linkParts, todoParts } from "./text";

  // A board as a sheet: one row per pinned item, same record as the pin.
  let {
    rows,
    items,
    links,
    columns,
    tasks,
    ctx,
    scope,
    selected,
    onselect,
    onopen,
    ontitle,
    onfield,
    oncolumns,
    onaddoption,
    onaddrow,
    onaddtask,
    oncycle,
  }: {
    rows: Item[];
    items: Record<string, Item>;
    links: Link[];
    columns: Column[];
    tasks: Task[];
    ctx: CellCtx;
    scope: Scope;
    selected: string | null;
    onselect: (id: string) => void;
    onopen: (id: string) => void;
    ontitle: (id: string, title: string) => void;
    onfield: (id: string, colId: string, v: FieldValue | null) => void;
    oncolumns: (cols: Column[]) => void;
    onaddoption: (c: Column, opt: string) => void;
    onaddrow: () => void;
    onaddtask: (itemId: string) => void;
    oncycle: (t: Task) => void;
  } = $props();

  const tiesOf = (id: string) =>
    links.flatMap((l) => (l.from === id ? [l.to] : l.to === id ? [l.from] : [])).filter((x) => items[x]);

  function detail(it: Item): string {
    switch (it.kind) {
      case "contact":
        return [it.contact?.role, it.contact?.company, it.contact?.email].filter(Boolean).join(" · ");
      case "link":
        return linkParts(it.text).host;
      case "photo":
      case "file":
        return it.fileName ?? "";
      case "todo": {
        const t = todoParts(it.text).tasks;
        return t.length ? `${t.filter((x) => x.done).length}/${t.length} done` : "";
      }
      default:
        return it.text.split("\n").slice(1).join(" ").replace(/\*\*/g, "").trim();
    }
  }
  // A link's text is its address plus a title, so its name isn't edited here.
  const editable = (it: Item) => it.kind !== "link";
  const isControl = (e: Event) => (e.target as Element).closest("input, select, textarea, button, a, label");
</script>

<table class="sh">
  <thead>
    <tr>
      <th><SortBtn key="kind" label="Kind" /></th>
      <th><SortBtn key="item" label="Item" /></th>
      {#each columns as c (c.id)}
        <th><ColumnHead col={c} onchanged={(n) => oncolumns(n ? columns.map((x) => (x.id === c.id ? n : x)) : columns.filter((x) => x.id !== c.id))} /><SortBtn key={c.id} /></th>
      {/each}
      <th class="sh-w"><AddColumn {scope} oncreated={(c) => oncolumns([...columns, c])} /></th>
      <th>Detail</th>
      <th>Tied to</th>
      <th><SortBtn key="tasks" label="Tasks" /></th>
    </tr>
  </thead>
  <tbody>
    {#each rows as it (it.id)}
      {@const its = tasks.filter((t) => t.itemId === it.id)}
      <tr class="sh-row" class:sh-sel={selected === it.id} data-row={it.id}
        onclick={(e) => !isControl(e) && onselect(it.id)}
        onfocusin={() => selected !== it.id && onselect(it.id)}
        ondblclick={(e) => !isControl(e) && onopen(it.id)}>
        <td class="sh-kind">{it.kind}</td>
        <td>
          {#if editable(it)}
            <input class="sh-in" data-row-title={it.id} value={it.text.split("\n", 1)[0]} placeholder="Untitled"
              onchange={(e) => ontitle(it.id, e.currentTarget.value)}
              onkeydown={(e) => e.key === "Enter" && e.currentTarget.blur()} />
          {:else}
            <span class="name">{itemLabel(it)}</span>
          {/if}
        </td>
        {#each columns as c (c.id)}
          <td class="cf">
            <Cell col={c} value={it.f?.[c.id]} {ctx} recId={it.id} recBoard={ctx.uploadBoard}
              onchange={(v) => onfield(it.id, c.id, v)} onaddoption={(o) => onaddoption(c, o)} />
          </td>
        {/each}
        <td></td>
        <td class="detail" title={detail(it)}>{short(detail(it), 60)}</td>
        <td>
          {#each tiesOf(it.id) as id (id)}
            <button class="sh-chip tie" onclick={() => onselect(id)}>{short(itemLabel(items[id]))}</button>
          {/each}
        </td>
        <td class="tasks">
          {#each its as t (t.id)}
            <div class="tk">
              <button class="sh-bullet {t.status}" title="{t.status}: click to advance" aria-label="Status {t.status}" onclick={() => oncycle(t)}></button>
              <span class:sh-done={t.status === "done"}>{t.title}</span>
            </div>
          {/each}
          <button class="addtk" onclick={() => onaddtask(it.id)}>+ task</button>
        </td>
      </tr>
    {/each}
  </tbody>
</table>
<div class="sh-add"><button onclick={onaddrow}>+ Add row</button></div>

<style>
  tr.sh-row { cursor: pointer; }
  .name { display: inline-block; min-width: 160px; }
  .detail { color: #555; max-width: 260px; }
  .tie { cursor: pointer; }
  .tasks { min-width: 180px; }
  .tk { display: flex; gap: 6px; align-items: flex-start; margin-bottom: 3px; }
  .tk .sh-bullet { margin-top: 2px; }
  .addtk { background: none; border: 0; padding: 0; font: 11px var(--mono); color: #aaa; cursor: pointer; visibility: hidden; }
  tr:hover .addtk { visibility: visible; }
  .addtk:hover { color: var(--ink); }
</style>
