<script lang="ts">
  import SignupForm from "#lib/components/SignupForm.svelte";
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
      <SignupForm />
    </div>
  </main>
{/if}
