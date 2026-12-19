<script lang="ts">
  import { untrack } from "svelte";
  import type { InviteInfo, TokenInfo } from "#lib/accounts/service";

  let {
    email,
    isOwner,
    initialTokens,
    initialInvites,
  }: {
    email: string;
    isOwner: boolean;
    initialTokens: TokenInfo[];
    initialInvites: InviteInfo[];
  } = $props();

  const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : "never");

  async function call(method: string, url: string, body?: unknown) {
    const res = await fetch(url, {
      method,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (res.status === 401) {
      window.location.href = "/login";
      throw new Error("Signed out");
    }
    const data = res.status === 204 ? null : await res.json().catch(() => null);
    if (!res.ok) throw new Error((data as { error?: string } | null)?.error ?? "Something went wrong.");
    return data;
  }

  // Seeded once from the server-rendered props, then owned locally (as useState did).
  let tokens = $state(untrack(() => initialTokens));
  let invites = $state(untrack(() => initialInvites));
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
    const data = (await call("GET", "/api/account")) as { tokens: TokenInfo[]; invites: InviteInfo[] };
    tokens = data.tokens;
    invites = data.invites;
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

  const addInvite = () =>
    run(async () => {
      const made = (await call("POST", "/api/account/invites", { hours: 72 })) as { path: string };
      fresh = { label: "Invite link (one use, 3 days)", secret: `${window.location.origin}${made.path}` };
      await reload();
    });

  const withdraw = (id: string) =>
    run(async () => {
      await call("DELETE", `/api/account/invites/${id}`);
      await reload();
    });

  const signOut = (everywhere: boolean) =>
    run(async () => {
      await call("POST", "/api/logout", { everywhere });
      window.location.href = "/login";
    });
</script>

<div class="account-card">
  <p>
    <a href="/">← Back to the board</a>
  </p>
  <h1>Account</h1>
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

  <h2>MCP credentials</h2>
  <p class="account-muted">
    Each one lets an AI client read your board and pin notes and string to it, through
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

  {#if isOwner}
    <h2>Invites</h2>
    <p class="account-muted">An invite link makes one account with its own empty, private board.</p>
    <button disabled={busy} onclick={addInvite}>New invite link</button>
    <ul class="account-list">
      {#each invites as i (i.id)}
        <li class={i.status === "open" ? "" : "revoked"}>
          <span>{i.status} · made {when(i.createdAt)} · expires {when(i.expiresAt)}</span>
          {#if i.status === "open"}
            <button disabled={busy} onclick={() => withdraw(i.id)}>Withdraw</button>
          {/if}
        </li>
      {/each}
    </ul>
  {/if}

  <h2>Sign out</h2>
  <div class="account-row">
    <button disabled={busy} onclick={() => signOut(false)}>Sign out</button>
    <button disabled={busy} onclick={() => signOut(true)}>Sign out everywhere</button>
  </div>
</div>
