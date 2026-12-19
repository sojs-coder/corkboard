<script lang="ts">
  import { untrack } from "svelte";
  import type { BoardInfo } from "#lib/accounts/boards";
  import { send } from "./api";

  let { email, boards: initialBoards }: { email: string; boards: BoardInfo[] } = $props();

  // Seeded once from the server-rendered props, then owned locally.
  let boards = $state(untrack(() => initialBoards));
  let name = $state("");
  let code = $state("");
  let error = $state("");
  let busy = $state(false);

  const open = (id: string) => {
    window.location.href = `/b/${encodeURIComponent(id)}`;
  };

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

  const create = () =>
    run(async () => {
      const made = (await send("POST", "/api/boards", { name: name.trim() })) as BoardInfo;
      boards = [...boards, made];
      name = "";
      open(made.id);
    });

  const join = () =>
    run(async () => {
      const res = (await send("POST", "/api/boards/join", { code: code.trim() })) as { boardId: string };
      code = "";
      open(res.boardId);
    });

  const signOut = () =>
    run(async () => {
      await send("POST", "/api/logout", {});
      window.location.href = "/login";
    });

  const people = (n: number) => (n === 1 ? "just you" : `${n} people`);
</script>

<div class="account-card">
  <h1>Boards</h1>
  <p class="account-muted">Signed in as {email} · <a href="/people">People</a> · <a href="/account">Account</a></p>

  {#if error}<p class="login-error" role="alert">{error}</p>{/if}

  <ul class="account-list board-list">
    {#each boards as b (b.id)}
      <li>
        <a class="board-link" href="/b/{encodeURIComponent(b.id)}">
          <strong>{b.name}</strong>
          <small>{b.role === "owner" ? "Yours" : "Shared with you"} · {people(b.members)}</small>
        </a>
      </li>
    {/each}
    {#if !boards.length}<li class="account-muted">No boards yet. Make one below.</li>{/if}
  </ul>

  <h2>New board</h2>
  <form
    class="account-row"
    onsubmit={(e) => {
      e.preventDefault();
      create();
    }}
  >
    <input placeholder="Name, e.g. Trip ideas" bind:value={name} maxlength={80} aria-label="Board name" />
    <button disabled={busy || !name.trim()}>Create</button>
  </form>

  <h2>Join with a code</h2>
  <p class="account-muted">Someone who owns a board can give you a share code from its Share page.</p>
  <form
    class="account-row"
    onsubmit={(e) => {
      e.preventDefault();
      join();
    }}
  >
    <input
      class="code-input"
      placeholder="XXXX-XXXX-XXXX"
      bind:value={code}
      maxlength={40}
      autocomplete="off"
      autocapitalize="characters"
      spellcheck={false}
      aria-label="Share code"
    />
    <button disabled={busy || !code.trim()}>Join</button>
  </form>

  <h2>Sign out</h2>
  <div class="account-row">
    <button disabled={busy} onclick={signOut}>Sign out</button>
  </div>
</div>
