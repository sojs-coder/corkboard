<script lang="ts">
  let { withEmail = false }: { withEmail?: boolean } = $props();

  let email = $state("");
  let password = $state("");
  let error = $state("");
  let busy = $state(false);

  async function submit(e: SubmitEvent) {
    e.preventDefault();
    busy = true;
    error = "";
    const res = await fetch("/api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(withEmail ? { email, password } : { password }),
    }).catch(() => null);
    busy = false;
    if (res?.ok) {
      window.location.href = "/";
    } else if (res?.status === 429) {
      error = "Too many tries. Wait a few minutes.";
    } else {
      error =
        res?.status === 401
          ? withEmail
            ? "That email and password didn't work."
            : "That password didn't work."
          : "Couldn't sign in. Try again.";
    }
  }
</script>

<form onsubmit={submit} class="login-form">
  {#if withEmail}
    <!-- svelte-ignore a11y_autofocus -->
    <input
      type="email"
      autocomplete="username"
      placeholder="Email"
      bind:value={email}
      autofocus
      aria-label="Email"
    />
  {/if}
  <!-- svelte-ignore a11y_autofocus -->
  <input
    type="password"
    autocomplete="current-password"
    placeholder="Password"
    bind:value={password}
    autofocus={!withEmail}
    aria-label="Password"
  />
  <button type="submit" disabled={busy || !password || (withEmail && !email)}>
    {busy ? "Opening…" : "Open the board"}
  </button>
  {#if error}<p class="login-error">{error}</p>{/if}
  {#if withEmail}
    <p class="login-switch">No account? <a href="/signup">Create one</a></p>
  {/if}
</form>
