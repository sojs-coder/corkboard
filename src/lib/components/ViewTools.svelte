<script lang="ts">
  import { view } from "./rowview.svelte";

  // Top-bar search plus one-click filter chips.
  let { chips = [], label = "Search" }: { chips?: { id: string; label: string }[]; label?: string } = $props();
</script>

<div class="vt">
  {#each chips as c (c.id)}
    <button class="vchip" class:on={view.chips.has(c.id)} aria-pressed={view.chips.has(c.id)} onclick={() => view.toggle(c.id)}>{c.label}</button>
  {/each}
  <input class="vsearch" type="search" placeholder={label} aria-label={label}
    bind:value={() => view.q, (v) => (view.q = v)} />
</div>

<style>
  .vt { margin-left: auto; display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
  .vchip { font: 11px var(--mono); border: 1px solid var(--rule); border-radius: 99px; padding: 3px 10px; background: none; color: #555; cursor: pointer; white-space: nowrap; }
  .vchip:hover { border-color: var(--ink); color: var(--ink); }
  .vchip.on { background: var(--ink); border-color: var(--ink); color: #fff; }
  .vsearch { width: min(240px, 40vw); border: 0; border-bottom: 1px solid var(--rule); background: none; padding: 5px 0; font: inherit; outline: none; margin-left: 6px; }
  .vsearch:focus { border-bottom-color: var(--ink); }
</style>
