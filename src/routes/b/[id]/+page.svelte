<script lang="ts">
  import { page } from "$app/state";
  import Board from "#lib/components/Board.svelte";
  import Shell from "#lib/components/Shell.svelte";
  import Unavailable from "#lib/components/Unavailable.svelte";
  import type { PageProps } from "./$types";

  let { data }: PageProps = $props();
  const card = $derived(page.url.searchParams.get("card"));
  const focus = $derived(page.url.searchParams.get("item"));
</script>

<svelte:head><title>{data.unavailable ? "Board" : data.boardName}</title></svelte:head>

{#if data.unavailable}
  <Unavailable />
{:else}
  <Shell>
    {#key data.boardId}
      <Board
        initial={data.board}
        boardId={data.boardId}
        boardName={data.boardName}
        github={data.github}
        boards={data.boards}
        role={data.role}
        fileBase={data.fileBase}
        columns={data.columns}
        tasks={data.tasks}
        people={data.people}
        itemRefs={data.itemRefs}
        taskBoard={data.taskBoard}
        sessions={data.sessions}
        {card}
        {focus}
      />
    {/key}
  </Shell>
{/if}
