<script lang="ts">
  import Board from "#lib/components/Board.svelte";
  import Unavailable from "#lib/components/Unavailable.svelte";
  import type { PageProps } from "./$types";

  let { data }: PageProps = $props();
</script>

{#if data.mode === "unavailable"}
  <Unavailable />
{:else}
  <Board initial={data.board} canSignOut={data.canSignOut} accountLink={false} fileBase={data.fileBase} />
{/if}
