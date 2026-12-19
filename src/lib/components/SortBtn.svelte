<script lang="ts">
  import { view } from "./rowview.svelte";

  // A header's sort toggle: ascending, descending, off.
  let { key, label = "" }: { key: string; label?: string } = $props();
  const dir = $derived(view.sort?.key === key ? view.sort.dir : 0);
</script>

<button class="sortbtn" class:on={dir} title="Sort" aria-label="Sort by {label || key}"
  onclick={() => view.cycle(key)}>{label}<i>{dir === 1 ? "↑" : dir === -1 ? "↓" : "↕"}</i></button>

<style>
  .sortbtn { background: none; border: 0; padding: 0; font: inherit; color: inherit; cursor: pointer; white-space: nowrap; }
  .sortbtn i { font-style: normal; margin-left: 3px; opacity: 0.25; font-size: 10px; }
  .sortbtn:hover i, .sortbtn.on i { opacity: 1; }
</style>
