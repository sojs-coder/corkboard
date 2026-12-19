<script lang="ts">
  import SharePanel from "#lib/components/SharePanel.svelte";
  import Unavailable from "#lib/components/Unavailable.svelte";
  import type { PageProps } from "./$types";

  let { data }: PageProps = $props();
</script>

{#if data.unavailable}
  <Unavailable />
{:else}
  <main class="account">
    {#key data.board.id}
      <SharePanel board={data.board} members={data.members} codes={data.codes} me={data.me} />
    {/key}
  </main>
{/if}
