<script lang="ts">
  import LoginForm from "#lib/components/LoginForm.svelte";
  import Unavailable from "#lib/components/Unavailable.svelte";
  import type { PageProps } from "./$types";

  let { data }: PageProps = $props();
</script>

{#if data.unavailable}
  <Unavailable />
{:else}
  <main class="login">
    <div class="login-card">
      <h1>Vision board</h1>
      {#if data.misconfigured}
        <p class="login-note">
          This server has no password set. Set AUTH_PASSWORD (and AUTH_SECRET) and restart it.
        </p>
      {:else}
        <LoginForm withEmail={data.withEmail} />
      {/if}
    </div>
  </main>
{/if}
