<script lang="ts">
  // The invite travels after "#" in the link, so it never reaches the server
  // until this form sends it in a request body.
  const readInvite = () => new URLSearchParams(window.location.hash.slice(1)).get("invite") ?? "";

  // Empty during SSR; read from location.hash once mounted, and on every hashchange.
  let invite = $state("");
  let email = $state("");
  let password = $state("");
  let error = $state("");
  let busy = $state(false);

  $effect(() => {
    const update = () => {
      invite = readInvite();
    };
    update();
    window.addEventListener("hashchange", update);
    return () => window.removeEventListener("hashchange", update);
  });

  async function submit(e: SubmitEvent) {
    e.preventDefault();
    busy = true;
    error = "";
    const res = await fetch("/api/signup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ invite, email, password }),
    }).catch(() => null);
    busy = false;
    if (res?.ok) {
      history.replaceState(null, "", "/signup");
      window.location.href = "/";
      return;
    }
    const msg = ((await res?.json().catch(() => null)) as { error?: string } | null)?.error;
    error = msg ?? "Couldn't make the account. Try again.";
  }
</script>

{#if !invite}
  <p class="login-note">You need an invite link to make an account.</p>
{:else}
  <form onsubmit={submit} class="login-form">
    <!-- svelte-ignore a11y_autofocus -->
    <input
      type="email"
      autocomplete="username"
      placeholder="Email"
      bind:value={email}
      autofocus
      aria-label="Email"
    />
    <input
      type="password"
      autocomplete="new-password"
      placeholder="New password (10+ characters)"
      bind:value={password}
      aria-label="New password"
    />
    <button type="submit" disabled={busy || !email || password.length < 10}>
      {busy ? "Making…" : "Make my board"}
    </button>
    {#if error}<p class="login-error">{error}</p>{/if}
  </form>
{/if}
