<script lang="ts">
  import Board from "#lib/components/Board.svelte";
  import Unavailable from "#lib/components/Unavailable.svelte";
  import type { PageProps } from "./$types";

  let { data }: PageProps = $props();
</script>

{#if data.unavailable}
  <Unavailable />
{:else}
  {#key data.boardId}
    <Board
      initial={data.board}
      boardId={data.boardId}
      boardName={data.boardName}
      github={data.github}
      boards={data.boards}
      role={data.role}
      canSignOut={true}
      accountLink={true}
      fileBase={data.fileBase}
    />
  {/key}
{/if}
