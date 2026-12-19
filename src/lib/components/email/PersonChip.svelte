<script lang="ts">
  import { send } from "../api";
  import type { Addr, BoardRef } from "./types";

  // A known sender's name (links to People), or "+ Add to people" with a board picker.
  let { addr, known, boards, onAdded }: {
    addr: Addr; known: Map<string, string>; boards: BoardRef[]; onAdded: (email: string, name: string) => void;
  } = $props();

  const name = $derived(known.get(addr.email));
  let picking = $state(false);
  let board = $state("");
  let err = $state("");

  async function add() {
    err = "";
    try {
      const r = (await send("POST", "/api/email/people", { board: board || boards[0]?.id, name: addr.name, email: addr.email })) as { name: string };
      onAdded(addr.email, r.name);
      picking = false;
    } catch (e) {
      err = (e as Error).message;
    }
  }
</script>

{#if name}
  <a class="chip" href="/people">{name}</a>
{:else if !addr.email}
  <!-- nothing to match on -->
{:else if picking}
  <span class="pick">
    <select bind:value={board} aria-label="Board">
      {#each boards as b (b.id)}<option value={b.id}>{b.name}</option>{/each}
    </select>
    <button class="btn dark" onclick={add} disabled={!boards.length}>Add</button>
    <button class="x" onclick={() => (picking = false)} aria-label="Cancel">×</button>
    {#if err}<span class="err">{err}</span>{/if}
  </span>
{:else}
  <button class="add" onclick={(e) => { e.stopPropagation(); board = boards[0]?.id ?? ""; picking = true; }}>+ Add to people</button>
{/if}

<style>
  .chip { font: 11px var(--mono); background: #e8f0e0; color: #2d5a1a; border-radius: 10px; padding: 1px 8px; text-decoration: none; white-space: nowrap; }
  .add { font: 11px var(--mono); border: 1px dashed #aaa; background: none; border-radius: 10px; padding: 1px 8px; color: #666; cursor: pointer; white-space: nowrap; }
  .add:hover { border-color: var(--ink); color: var(--ink); }
  .pick { display: inline-flex; align-items: center; gap: 6px; }
  .pick select { font: 12px var(--ui); padding: 3px 4px; border: 1px solid var(--rule); border-radius: 6px; background: #fff; }
  .pick .btn { padding: 3px 10px; }
  .x { border: 0; background: none; font-size: 16px; color: #888; cursor: pointer; padding: 0 2px; }
  .err { color: #c4302b; font-size: 12px; }
</style>
