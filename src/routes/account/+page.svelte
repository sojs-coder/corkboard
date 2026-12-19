<script lang="ts">
  import AccountPanel from "#lib/components/AccountPanel.svelte";
  import Unavailable from "#lib/components/Unavailable.svelte";
  import type { PageProps } from "./$types";

  let { data }: PageProps = $props();
</script>

{#if data.unavailable}
  <Unavailable />
{:else}
  <main class="account">
    <AccountPanel
      email={data.email}
      isOwner={data.isOwner}
      initialTokens={data.initialTokens}
      initialInvites={data.initialInvites}
    />
  </main>
{/if}
