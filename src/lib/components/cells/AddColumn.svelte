<script lang="ts">
  import { tick } from "svelte";
  import type { Column, ColumnType, Scope } from "#lib/sheets";
  import { send } from "../api";
  import { TYPE_GROUPS, TYPES } from "./meta";

  // The "+ column" button and its type picker.
  let { scope, oncreated }: { scope: Scope; oncreated: (c: Column) => void } = $props();

  let open = $state<{ left: number; top: number } | null>(null);
  let type = $state<ColumnType>("text");
  let name = $state("");
  let opts = $state("");
  let err = $state("");
  let pop = $state<HTMLDivElement>();
  let nameInput = $state<HTMLInputElement>();

  async function show(e: MouseEvent) {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    open = { left: Math.max(8, Math.min(r.left, innerWidth - 470)), top: Math.max(8, Math.min(r.bottom + 6, innerHeight - 440)) };
    type = "text";
    name = opts = err = "";
    await tick();
    nameInput?.focus();
  }

  async function create() {
    const options = opts.split(",").map((s) => s.trim()).filter(Boolean);
    try {
      const c = (await send("POST", "/api/columns", { scope, name: name.trim() || TYPES[type].label, type, options })) as Column;
      open = null;
      oncreated(c);
    } catch (e) {
      err = e instanceof Error ? e.message : "Couldn't add the column.";
    }
  }
</script>

<svelte:window onpointerdown={(e) => { if (open && pop && !pop.contains(e.target as Node)) open = null; }} />

<button class="addcol" onclick={show}>+ column</button>

{#if open}
  <div class="pop" bind:this={pop} style:left="{open.left}px" style:top="{open.top}px">
    <input bind:this={nameInput} bind:value={name} placeholder={TYPES[type].label}
      onkeydown={(e) => { if (e.key === "Enter") create(); if (e.key === "Escape") open = null; }} />
    {#each TYPE_GROUPS as g (g)}
      <div>
        <div class="lbl">{g}</div>
        <div class="grid">
          {#each Object.entries(TYPES).filter(([, t]) => t.group === g) as [k, t] (k)}
            <button class="tb" class:on={k === type} title={t.hint} onclick={() => (type = k as ColumnType)}><b>{t.icon}</b>{t.label}</button>
          {/each}
        </div>
      </div>
    {/each}
    <div class="typehint">{TYPES[type].hint}</div>
    {#if type === "select" || type === "multi"}
      <input bind:value={opts} placeholder="Choices, comma separated" onkeydown={(e) => e.key === "Enter" && create()} />
    {/if}
    {#if err}<div class="err">{err}</div>{/if}
    <div class="row"><button class="lbl" onclick={() => (open = null)}>Cancel</button><button class="go" onclick={create}>Add column</button></div>
  </div>
{/if}

<style>
  .addcol { font: 12px var(--mono); color: #888; border: 1px dashed #ccc; border-radius: 4px; padding: 1px 7px; background: none; cursor: pointer; white-space: nowrap; }
  .addcol:hover { color: var(--ink); border-color: var(--ink); }
  .pop { position: fixed; z-index: 40; width: 450px; display: grid; gap: 10px; padding: 14px; background: #fff; border: 1px solid var(--ink); border-radius: 8px; box-shadow: 0 20px 80px #0003; font: 14px var(--ui); color: var(--ink); text-transform: none; letter-spacing: 0; text-align: left; white-space: normal; }
  .pop input { border: 0; border-bottom: 1px solid var(--rule); padding: 6px 0; background: none; outline: none; font: inherit; }
  .pop input:focus { border-bottom-color: var(--ink); }
  .lbl { margin: 0 0 4px; background: none; border: 0; cursor: pointer; padding: 0; }
  .grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px; }
  .tb { display: flex; gap: 6px; align-items: center; padding: 7px 6px; border: 1px solid var(--rule); border-radius: 6px; background: #fff; font: 12px var(--ui); text-align: left; cursor: pointer; color: inherit; }
  .tb b { font: 13px var(--mono); width: 16px; text-align: center; color: #888; }
  .tb:hover { border-color: #999; }
  .tb.on { background: var(--ink); border-color: var(--ink); color: #fff; }
  .tb.on b { color: #fff; }
  .typehint { font-size: 12px; color: #888; }
  .err { font-size: 12px; color: #c4302b; }
  .row { display: flex; gap: 12px; justify-content: flex-end; align-items: center; }
  .go { background: var(--ink); color: #fff; border: 0; padding: 5px 12px; border-radius: 5px; font: 12px var(--mono); cursor: pointer; }
  @media (max-width: 720px) {
    .pop { left: 8px !important; right: 8px; width: auto; max-height: calc(100dvh - 16px); overflow: auto; }
    .pop input { font-size: 16px; }
    .grid { grid-template-columns: repeat(2, 1fr); }
    .tb, .go { min-height: 40px; }
  }
</style>
