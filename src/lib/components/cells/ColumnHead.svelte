<script lang="ts">
  import { tick } from "svelte";
  import type { Column } from "#lib/sheets";
  import { send } from "../api";
  import { TYPES } from "./meta";

  // A custom column's header: name and type; click for rename and delete.
  let { col, onchanged }: { col: Column; onchanged: (c: Column | null) => void } = $props();

  let open = $state<{ left: number; top: number } | null>(null);
  let name = $state("");
  let pop = $state<HTMLDivElement>();
  let input = $state<HTMLInputElement>();

  async function show(e: MouseEvent) {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    open = { left: Math.max(8, Math.min(r.left, innerWidth - 230)), top: r.bottom + 6 };
    name = col.name;
    await tick();
    input?.select();
  }

  async function rename() {
    const n = name.trim();
    open = null;
    if (!n || n === col.name) return;
    try {
      onchanged((await send("PATCH", `/api/columns/${encodeURIComponent(col.id)}`, { name: n })) as Column);
    } catch (e) {
      alert(e instanceof Error ? e.message : "Couldn't rename the column.");
    }
  }

  async function remove() {
    open = null;
    if (!confirm(`Delete the column “${col.name}”?`)) return;
    try {
      await send("DELETE", `/api/columns/${encodeURIComponent(col.id)}`);
      onchanged(null);
    } catch (e) {
      alert(e instanceof Error ? e.message : "Couldn't delete the column.");
    }
  }
</script>

<svelte:window onpointerdown={(e) => { if (open && pop && !pop.contains(e.target as Node)) open = null; }} />

<button class="head" onclick={show} title="{TYPES[col.type].label}: rename or delete">
  <span class="lbl">{col.name}</span> <span class="ic">{TYPES[col.type].icon}</span>
</button>

{#if open}
  <div class="pop" bind:this={pop} style:left="{open.left}px" style:top="{open.top}px">
    <input bind:this={input} bind:value={name} onkeydown={(e) => { if (e.key === "Enter") rename(); if (e.key === "Escape") open = null; }} />
    <div class="row">
      <button class="del" onclick={remove}>Delete column</button>
      <button class="go" onclick={rename}>Rename</button>
    </div>
  </div>
{/if}

<style>
  .head { background: none; border: 0; padding: 0; cursor: pointer; white-space: nowrap; display: inline-flex; gap: 4px; align-items: baseline; }
  .head .lbl { color: var(--ink); }
  .ic { font: 11px var(--mono); color: #888; }
  .pop { position: fixed; z-index: 40; width: 220px; display: grid; gap: 10px; padding: 12px; background: #fff; border: 1px solid var(--ink); border-radius: 8px; box-shadow: 0 20px 80px #0003; font: 14px var(--ui); text-transform: none; letter-spacing: 0; color: var(--ink); }
  .pop input { border: 0; border-bottom: 1px solid var(--ink); padding: 5px 0; background: none; outline: none; font: inherit; }
  .row { display: flex; justify-content: space-between; align-items: center; }
  .del { background: none; border: 0; padding: 0; color: #c4302b; font: 12px var(--mono); cursor: pointer; }
  .go { background: var(--ink); color: #fff; border: 0; padding: 4px 10px; border-radius: 5px; font: 12px var(--mono); cursor: pointer; }
</style>
