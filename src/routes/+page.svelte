<script lang="ts">
  import Board from "#lib/components/Board.svelte";
  import Unavailable from "#lib/components/Unavailable.svelte";
  import type { PageProps } from "./$types";

  let { data }: PageProps = $props();
</script>

{#if data.unavailable}
  <Unavailable />
{:else}
  <Board initial={data.board} canSignOut={data.canSignOut} accountLink={data.accountLink} fileBase={data.fileBase} />
{/if}
