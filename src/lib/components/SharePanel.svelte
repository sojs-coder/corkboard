<script lang="ts">
  import { untrack } from "svelte";
  import type { BoardInfo, MemberInfo, ShareCodeInfo } from "#lib/accounts/boards";
  import { send } from "./api";
  import { page } from "$app/state";

  let {
    board: initialBoard,
    members: initialMembers,
    codes: initialCodes,
    me,
  }: {
    board: BoardInfo;
    members: MemberInfo[];
    codes: ShareCodeInfo[];
    /** The signed-in account's id. */
    me: string;
  } = $props();

  // Seeded once from the server-rendered props, then owned locally.
  let board = $state(untrack(() => initialBoard));
  let members = $state(untrack(() => initialMembers));
  let codes = $state(untrack(() => initialCodes));
  let name = $state(untrack(() => initialBoard.name));
  let github = $state(untrack(() => initialBoard.github.join("\n")));
  let hours = $state(168);
  let fresh = $state<{ code: string; expiresAt: string } | null>(null);
  let copied = $state("");
  let error = $state("");
  let busy = $state(false);
  let codeField = $state<HTMLInputElement>();

  const isOwner = $derived(board.role === "owner");
  const base = $derived(`/api/boards/${encodeURIComponent(board.id)}`);
  // With tables installed a board is called a project.
  const noun = $derived(page.data.hasTables ? "project" : "board");
  const boardHref = $derived(page.data.hasTables ? `/tables?project=${encodeURIComponent(board.id)}` : `/b/${encodeURIComponent(board.id)}`);
  const when = (iso: string) => new Date(iso).toLocaleString();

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
    const data = (await send("GET", `${base}/members`)) as {
      board: BoardInfo;
      members: MemberInfo[];
      codes: ShareCodeInfo[];
    };
    board = data.board;
    members = data.members;
    codes = data.codes;
  };

  const makeCode = () =>
    run(async () => {
      const made = (await send("POST", `${base}/codes`, { hours })) as { code: string; info: ShareCodeInfo };
      fresh = { code: made.code, expiresAt: made.info.expiresAt };
      copied = "";
      await reload();
    });

  const copy = async () => {
    if (!fresh) return;
    try {
      await navigator.clipboard.writeText(fresh.code);
      copied = "Copied.";
    } catch {
      // No clipboard (plain http, or refused): select it so it can be copied by hand.
      codeField?.focus();
      codeField?.select();
      copied = "Selected. Copy it from your keyboard or menu.";
    }
  };

  const revokeCode = (id: string) =>
    run(async () => {
      await send("DELETE", `${base}/codes/${encodeURIComponent(id)}`);
      await reload();
    });

  const removeMember = (m: MemberInfo) => {
    if (!confirm(`Take ${m.email} off this ${noun}? They won't see it any more.`)) return;
    run(async () => {
      await send("DELETE", `${base}/members/${encodeURIComponent(m.accountId)}`);
      await reload();
    });
  };

  const saveGithub = () =>
    run(async () => {
      board = (await send("PATCH", base, { github })) as BoardInfo;
      github = board.github.join("\n");
    });

  const rename = () =>
    run(async () => {
      board = (await send("PATCH", base, { name: name.trim() })) as BoardInfo;
      name = board.name;
    });

  const remove = () => {
    if (!confirm(`Delete “${board.name}” and everything on it, for everyone? This can't be undone.`)) return;
    run(async () => {
      await send("DELETE", base);
      window.location.href = "/";
    });
  };

  const leave = () => {
    if (!confirm(`Leave “${board.name}”? You'll need a new code to come back.`)) return;
    run(async () => {
      await send("DELETE", base);
      window.location.href = "/";
    });
  };
</script>

<div class="account-card">
  <p>
    <a href={boardHref}>← Back to the {noun}</a>
  </p>
  <h1 class="share-title">{board.name}</h1>
  <p class="account-muted">{isOwner ? `You own this ${noun}.` : "Shared with you. You can change what's on it."}</p>

  {#if error}<p class="login-error" role="alert">{error}</p>{/if}

  {#if isOwner}
    <h2>Share codes</h2>
    <p class="account-muted">
      Anyone with an account who enters a code can see and change this {noun} until the code expires or you
      revoke it. Revoking a code doesn't take anyone off; remove them below.
    </p>

    {#if fresh}
      <div class="account-secret" role="alert">
        <strong>New share code</strong>
        <p>Copy it now. It won't be shown again. Works until {when(fresh.expiresAt)}.</p>
        <div class="account-row">
          <input
            bind:this={codeField}
            class="share-code"
            readonly
            value={fresh.code}
            onfocus={(e) => e.currentTarget.select()}
            aria-label="New share code"
          />
          <button onclick={copy}>Copy</button>
        </div>
        {#if copied}<p class="account-muted">{copied}</p>{/if}
        <button onclick={() => (fresh = null)}>Done</button>
      </div>
    {/if}

    <form
      class="account-row"
      onsubmit={(e) => {
        e.preventDefault();
        makeCode();
      }}
    >
      <select bind:value={hours} aria-label="Code lasts for">
        <option value={24}>Lasts 1 day</option>
        <option value={168}>Lasts 7 days</option>
        <option value={720}>Lasts 30 days</option>
      </select>
      <button disabled={busy}>Make a code</button>
    </form>
    <ul class="account-list">
      {#each codes as c (c.id)}
        <li>
          <span>
            <code>…{c.hint}</code>
            <br />
            <small>made {when(c.createdAt)} · expires {when(c.expiresAt)}</small>
          </span>
          <button disabled={busy} onclick={() => revokeCode(c.id)}>Revoke</button>
        </li>
      {/each}
      {#if !codes.length}<li class="account-muted">No live codes.</li>{/if}
    </ul>
  {/if}

  <h2>People</h2>
  <ul class="account-list">
    {#each members as m (m.accountId)}
      <li>
        <span class="member">
          <strong>{m.email}</strong>{m.accountId === me ? " (you)" : ""}
          <br />
          <small>{m.role === "owner" ? "owner" : "editor"} · joined {when(m.joinedAt)}</small>
        </span>
        {#if isOwner && m.accountId !== me}
          <button disabled={busy} onclick={() => removeMember(m)}>Remove</button>
        {/if}
      </li>
    {/each}
  </ul>

  {#if isOwner}
    <h2>Rename</h2>
    <form
      class="account-row"
      onsubmit={(e) => {
        e.preventDefault();
        rename();
      }}
    >
      <input bind:value={name} maxlength={80} aria-label={`${noun} name`} />
      <button disabled={busy || !name.trim() || name.trim() === board.name}>Save</button>
    </form>

    <h2>GitHub</h2>
    <p class="account-muted">
      Repos (<code>owner/repo</code>: every open issue and PR) or orgs (<code>org</code>: open issues and PRs, drafts
      included, that you opened or are assigned, plus PRs waiting on your review), or <code>@me</code> for all of that across GitHub, one per line. <strong>Sync GitHub</strong> on the {noun} pins them as links; each person syncs with
      their own token from the Account page.
    </p>
    <form
      class="account-row"
      onsubmit={(e) => {
        e.preventDefault();
        saveGithub();
      }}
    >
      <textarea bind:value={github} rows="3" placeholder="MeadowCognition/meadow" aria-label="GitHub repos and orgs"></textarea>
      <button disabled={busy || github.trim() === board.github.join("\n")}>Save</button>
    </form>

    <h2>Delete</h2>
    <p class="account-muted">Deletes the {noun} and everything on it, for everyone it's shared with.</p>
    <button class="share-danger" disabled={busy} onclick={remove}>Delete this {noun}</button>
  {:else}
    <h2>Leave</h2>
    <p class="account-muted">Takes this {noun} off your list. The owner and others keep it.</p>
    <button class="share-danger" disabled={busy} onclick={leave}>Leave this {noun}</button>
  {/if}
</div>
