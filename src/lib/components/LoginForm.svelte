<script lang="ts">
  let { withEmail = false }: { withEmail?: boolean } = $props();

  let email = $state("");
  let password = $state("");
  let error = $state("");
  let busy = $state(false);
  // "code" asks for an email address; "sent" asks for the code mailed to it.
  let step = $state<"password" | "code" | "sent">("password");
  let code = $state("");

  function go(next: typeof step) {
    step = next;
    code = "";
    error = "";
  }

  async function submit(e: SubmitEvent) {
    e.preventDefault();
    busy = true;
    error = "";
    const res = await fetch(step === "password" ? "/api/login" : "/api/login/code", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(
        step === "code" ? { email } : step === "sent" ? { email, code } : withEmail ? { email, password } : { password },
      ),
    }).catch(() => null);
    busy = false;
    if (res?.ok && step === "code") {
      go("sent");
    } else if (res?.ok) {
      window.location.href = "/";
    } else if (res?.status === 429) {
      error = "Too many tries. Wait a few minutes.";
    } else {
      error =
        res?.status === 401
          ? step === "sent"
            ? "That code is wrong or expired."
            : withEmail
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
      readonly={step === "sent"}
      autofocus
      aria-label="Email"
    />
  {/if}
  {#if step === "password"}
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
  {:else if step === "code"}
    <button type="submit" disabled={busy || !email}>{busy ? "Sending…" : "Email me a code"}</button>
  {:else}
    <p class="login-hint">If there's an account for that email, a code is on its way. It lasts 10 minutes.</p>
    <!-- svelte-ignore a11y_autofocus -->
    <input
      inputmode="numeric"
      autocomplete="one-time-code"
      placeholder="Code"
      bind:value={code}
      autofocus
      aria-label="Sign-in code"
    />
    <button type="submit" disabled={busy || !code}>{busy ? "Opening…" : "Open the board"}</button>
  {/if}
  {#if error}<p class="login-error">{error}</p>{/if}
  {#if withEmail}
    <p class="login-switch">
      {#if step === "password"}
        <button type="button" class="login-alt" onclick={() => go("code")}>Email me a code instead</button>
      {:else}
        {#if step === "sent"}
          <button type="button" class="login-alt" onclick={() => go("code")}>Send another code</button> ·
        {/if}
        <button type="button" class="login-alt" onclick={() => go("password")}>Use a password</button>
      {/if}
    </p>
    <p class="login-switch">No account? <a href="/signup">Create one</a></p>
  {/if}
</form>
