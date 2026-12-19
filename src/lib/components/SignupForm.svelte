<script lang="ts">
  let email = $state("");
  let password = $state("");
  let error = $state("");
  let busy = $state(false);

  async function submit(e: SubmitEvent) {
    e.preventDefault();
    busy = true;
    error = "";
    const res = await fetch("/api/signup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    }).catch(() => null);
    busy = false;
    if (res?.ok) {
      window.location.href = "/";
      return;
    }
    if (res?.status === 429) {
      error = "Too many tries. Wait a few minutes.";
      return;
    }
    const msg = ((await res?.json().catch(() => null)) as { error?: string } | null)?.error;
    error = msg ?? "Couldn't make the account. Try again.";
  }
</script>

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
    maxlength={200}
    aria-label="New password"
  />
  <button type="submit" disabled={busy || !email || password.length < 10}>
    {busy ? "Making…" : "Make my account"}
  </button>
  {#if error}<p class="login-error">{error}</p>{/if}
  <p class="login-switch">Have an account? <a href="/login">Sign in</a></p>
</form>
