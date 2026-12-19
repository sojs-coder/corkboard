<script lang="ts">
  import { untrack } from "svelte";
  import type { TokenInfo } from "#lib/accounts/service";
  import { send as call } from "./api";
  import { FONTS, applyFont, savedFont, type FontKey } from "#lib/fonts";

  let {
    email,
    initialTokens,
    github: initialGithub,
    canStoreGithub,
    google: initialGoogle,
    googleResult = null,
  }: {
    email: string;
    initialTokens: TokenInfo[];
    github: { login: string } | null;
    canStoreGithub: boolean;
    google: { configured: boolean; accounts: { id: string; email: string }[] };
    /** ?google= after connecting: the email, or "failed". */
    googleResult?: string | null;
  } = $props();

  const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : "never");

  // Seeded once from the server-rendered props, then owned locally (as useState did).
  let tokens = $state(untrack(() => initialTokens));
  let github = $state(untrack(() => initialGithub));
  let googleAccts = $state(untrack(() => initialGoogle.accounts));
  let ghToken = $state("");
  let name = $state("");
  let fresh = $state<{ label: string; secret: string } | null>(null);
  let error = $state("");
  let busy = $state(false);

  const run = async (fn: () => Promise<void>) => {
    busy = true;
    error = "";
    try {
      await fn();
    } catch (e) {
      error = (e as Error).message;
    } finally {
      busy = false;
    }
  };

  const reload = async () => {
    const data = (await call("GET", "/api/account")) as { tokens: TokenInfo[] };
    tokens = data.tokens;
  };

  const addToken = () =>
    run(async () => {
      const made = (await call("POST", "/api/account/tokens", { name })) as { name: string; token: string };
      fresh = { label: `Credential “${made.name}”`, secret: made.token };
      name = "";
      await reload();
    });

  const revoke = (id: string) =>
    run(async () => {
      await call("DELETE", `/api/account/tokens/${id}`);
      await reload();
    });

  const removeGoogle = (id: string) =>
    run(async () => {
      await call("DELETE", `/api/google/accounts/${encodeURIComponent(id)}`);
      googleAccts = googleAccts.filter((a) => a.id !== id);
    });

  const signOut = (everywhere: boolean) =>
    run(async () => {
      await call("POST", "/api/logout", { everywhere });
      window.location.href = "/login";
    });

  let font = $state<FontKey>("times");
  $effect(() => {
    font = savedFont();
  });
</script>

<div class="account-card">
  <p class="account-muted">Signed in as {email}</p>

  {#if fresh}
    <div class="account-secret" role="alert">
      <strong>{fresh.label}</strong>
      <p>Copy it now. It won't be shown again.</p>
      <input readonly value={fresh.secret} onfocus={(e) => e.currentTarget.select()} aria-label="New secret" />
      <button onclick={() => (fresh = null)}>Done</button>
    </div>
  {/if}
  {#if error}<p class="login-error">{error}</p>{/if}

  <h2>Font</h2>
  <label class="font-picker">
    <span class="account-muted">Board text</span>
    <select bind:value={font} onchange={() => applyFont(font, true)} style:font-family={FONTS[font].hand}>
      {#each Object.entries(FONTS) as [key, f] (key)}
        <option value={key} style:font-family={f.hand}>{f.label}</option>
      {/each}
    </select>
  </label>

  <h2>MCP credentials</h2>
  <p class="account-muted">
    Each one lets an AI client read every board you're on and pin notes and string to them (your first board unless it names another), through
    <code>/api/mcp</code> with the header <code>Authorization: Bearer …</code>. Give each client its own,
    and revoke any you no longer use.
  </p>
  <form
    class="account-row"
    onsubmit={(e) => {
      e.preventDefault();
      addToken();
    }}
  >
    <input placeholder="Name, e.g. Laptop" bind:value={name} maxlength={60} aria-label="Credential name" />
    <button disabled={busy || !name.trim()}>Create</button>
  </form>
  <ul class="account-list">
    {#each tokens as t (t.id)}
      <li class={t.revokedAt ? "revoked" : ""}>
        <span>
          <strong>{t.name}</strong> <code>{t.hint}</code>
          <br />
          <small>made {when(t.createdAt)} · last used {when(t.lastUsedAt)}{t.revokedAt ? ` · revoked ${when(t.revokedAt)}` : ""}</small>
        </span>
        {#if !t.revokedAt}
          <button disabled={busy} onclick={() => revoke(t.id)}>Revoke</button>
        {/if}
      </li>
    {/each}
    {#if !tokens.length}<li class="account-muted">None yet.</li>{/if}
  </ul>

  <h2>Google</h2>
  {#if googleResult === "failed"}
    <p class="login-error">Couldn't connect that Google account.</p>
  {:else if googleResult}
    <p class="account-muted">Connected {googleResult}.</p>
  {/if}
  {#if initialGoogle.configured}
    <ul class="account-list">
      {#each googleAccts as g (g.id)}
        <li>
          <span>{g.email}</span>
          <button disabled={busy} onclick={() => removeGoogle(g.id)}>Remove</button>
        </li>
      {/each}
    </ul>
    <p><a href="/api/google/connect">+ Connect Google account</a></p>
  {:else}
    <p class="account-muted">Needs GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and SECRETS_KEY on the server.</p>
  {/if}

  <h2>GitHub</h2>
  {#if github}
    <div class="account-row">
      <span>Connected as <strong>{github.login}</strong></span>
      <button disabled={busy} onclick={() => run(async () => { github = ((await call("PUT", "/api/account/github", { token: "" })) as { github: null }).github; })}>Disconnect</button>
    </div>
  {:else if canStoreGithub}
    <p class="account-muted">
      A GitHub token lets boards pull in issues and PRs. Make a fine-grained token with read access to issues and pull
      requests on the repos you want.
    </p>
    <form
      class="account-row"
      onsubmit={(e) => {
        e.preventDefault();
        run(async () => {
          github = ((await call("PUT", "/api/account/github", { token: ghToken })) as { github: { login: string } }).github;
          ghToken = "";
        });
      }}
    >
      <input type="password" placeholder="github_pat_…" bind:value={ghToken} autocomplete="off" aria-label="GitHub token" />
      <button disabled={busy || !ghToken.trim()}>Save</button>
    </form>
  {:else}
    <p class="account-muted">This server can't store GitHub tokens yet.</p>
  {/if}

  <h2>Sign out</h2>
  <div class="account-row">
    <button disabled={busy} onclick={() => signOut(false)}>Sign out</button>
    <button disabled={busy} onclick={() => signOut(true)}>Sign out everywhere</button>
  </div>
</div>
