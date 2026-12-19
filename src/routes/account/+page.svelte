<script lang="ts">
  import { onMount } from "svelte";
  import { page } from "$app/state";
  import { replaceState } from "$app/navigation";
  import AccountPanel from "#lib/components/AccountPanel.svelte";
  import Shell from "#lib/components/Shell.svelte";
  import Unavailable from "#lib/components/Unavailable.svelte";
  import type { PageProps } from "./$types";

  let { data }: PageProps = $props();

  // ?google= from the connect flow: shown once, then dropped from the URL.
  const googleResult = page.url.searchParams.get("google");
  onMount(() => {
    if (googleResult === null) return;
    const u = new URL(page.url.href);
    u.searchParams.delete("google");
    replaceState(u, page.state);
  });
</script>

<svelte:head><title>Account</title></svelte:head>

{#if data.unavailable}
  <Unavailable />
{:else}
  <Shell>
    <header class="pagehead"><h1>Account</h1></header>
    <div class="pagebody acct">
      <AccountPanel email={data.email} initialTokens={data.initialTokens} github={data.github} canStoreGithub={data.canStoreGithub}
        google={data.google} {googleResult} />
    </div>
  </Shell>
{/if}

<style>
  .acct { padding: 4px 20px 40px; }
  .acct :global(.account-card) { width: min(640px, 100%); background: none; box-shadow: none; padding: 0; color: var(--ink); font-family: var(--ui); }
  .acct :global(.account-card h2) { font: 10px var(--mono); text-transform: uppercase; letter-spacing: 0.04em; color: #888; margin: 24px 0 6px; }
  .acct :global(.account-muted) { color: #777; font-size: 13px; }
  .acct :global(.account-list li) { border-bottom-color: var(--rule); }
  .acct :global(.account-card a) { color: var(--ink); font-weight: 600; }
  .acct :global(.account-card button) { font: 12px var(--mono); border: 1px solid var(--ink); border-radius: 6px; padding: 5px 12px; background: none; color: var(--ink); }
  .acct :global(.account-card input) { border-color: var(--rule); border-radius: 5px; }
</style>
