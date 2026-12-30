<script lang="ts">
  import Shell from "#lib/components/Shell.svelte";
  import { invalidateAll } from "$app/navigation";
  import { send } from "#lib/components/api";
  import { groupOf, type SessionGroup } from "#lib/codeSessions";
  import type { SessionRow } from "#lib/accounts/sessions";
  import type { PageProps } from "./$types";
  import { page } from "$app/state";
  // With tables installed a board is called a project.
  const noun = $derived(page.data.hasTables ? "project" : "board");

  let { data }: PageProps = $props();

  let busy = $state(false);
  let err = $state("");
  let fresh = $state<SessionRow[] | null>(null);
  const sessions = $derived(fresh ?? data.sessions);

  const GROUPS: [SessionGroup, string][] = [["running", "Running"], ["review", "Needs review"], ["done", "Done"]];
  const grouped = $derived(
    GROUPS.map(([g, label]) => ({ g, label, rows: sessions.filter((s) => groupOf(s.task?.github) === g) })).filter((x) => x.rows.length),
  );

  async function refresh() {
    busy = true;
    err = "";
    try {
      fresh = ((await send("POST", "/api/sessions/refresh")) as { sessions: SessionRow[] }).sessions;
    } catch (e) {
      err = (e as Error).message;
    } finally {
      busy = false;
    }
  }

  const ago = (iso: string) => {
    const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
    return m < 60 ? `${m}m` : m < 1440 ? `${Math.round(m / 60)}h` : new Date(iso).toLocaleDateString();
  };
  const gh = (repo: string, path: string) => `https://github.com/${repo}/${path}`;

  // Routines: one row per board, token is write-only.
  type Draft = { repo: string; fireUrl: string; prompt: string; token: string };
  type R = { boardId: string; repo: string | null; fireUrl: string | null; prompt: string };
  const blank = (b: R): Draft => ({ repo: b.repo ?? "", fireUrl: b.fireUrl ?? "", prompt: b.prompt, token: "" });
  const initial = () => Object.fromEntries(data.routines.map((b) => [b.boardId, blank(b)]));
  let drafts = $state<Record<string, Draft>>(initial());
  $effect.pre(() => {
    for (const b of data.routines) if (!drafts[b.boardId]) drafts[b.boardId] = blank(b);
  });
  let rErr = $state<Record<string, string>>({});

  async function save(boardId: string) {
    rErr[boardId] = "";
    try {
      const d = drafts[boardId];
      await send("PUT", `/api/routines/${encodeURIComponent(boardId)}`, { repo: d.repo, fireUrl: d.fireUrl, prompt: d.prompt, token: d.token || undefined });
      d.token = "";
      await invalidateAll();
    } catch (e) {
      rErr[boardId] = (e as Error).message;
    }
  }

  async function remove(boardId: string) {
    rErr[boardId] = "";
    try {
      await send("DELETE", `/api/routines/${encodeURIComponent(boardId)}`);
      drafts[boardId] = { repo: "", fireUrl: "", prompt: "", token: "" };
      await invalidateAll();
    } catch (e) {
      rErr[boardId] = (e as Error).message;
    }
  }
</script>

<svelte:head><title>Sessions</title></svelte:head>

<Shell>
  <header class="pagehead">
    <h1>Sessions</h1>
    <div class="hdr-tools">
      {#if err}<span class="err">{err}</span>{/if}
      <button class="btn" onclick={refresh} disabled={busy}>{busy ? "Refreshing…" : "Refresh"}</button>
    </div>
  </header>
  <div class="pagebody">
    {#if !sessions.length}
      <p class="empty">No sessions.</p>
    {/if}
    {#each grouped as grp (grp.g)}
      <h2 class="lbl">{grp.label} · {grp.rows.length}</h2>
      <table>
        <thead>
          <tr><th>Issue</th><th>Task</th><th>Session</th><th>PR</th><th>CI</th><th>Review</th><th>State</th><th>Started</th></tr>
        </thead>
        <tbody>
          {#each grp.rows as s (s.id)}
            {@const g = s.task?.github}
            <tr>
              <td class="mono">
                {#if s.repo && s.issue}<a href={gh(s.repo, `issues/${s.issue}`)} target="_blank" rel="noopener noreferrer">{s.repo}#{s.issue}</a>{/if}
              </td>
              <td class="title">{s.task?.title ?? ""}</td>
              <td><a href={s.url} target="_blank" rel="noopener noreferrer">open</a></td>
              <td class="mono">
                {#if g?.pr && s.repo}
                  <a href={g.url ?? gh(s.repo, `pull/${g.pr}`)} target="_blank" rel="noopener noreferrer">#{g.pr}</a>{#if g.draft}<span class="tag">draft</span>{/if}
                {:else}
                  <span class="dim">claude/issue-{s.issue}</span>
                {/if}
              </td>
              <td><span class="ci {g?.ci ?? ''}">{g?.ci ?? ""}</span></td>
              <td>{g?.review ?? ""}</td>
              <td>{g?.state === "merged" || g?.state === "closed" ? g.state : ""}</td>
              <td class="dim" title={new Date(s.createdAt).toLocaleString()}>{ago(s.createdAt)}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    {/each}

    <h2 class="lbl">Routines</h2>
    <p class="hint-r">Optional. Link a {noun} to a Claude Code routine with an API trigger, and ▶ Start on that {noun}'s GitHub-issue tasks opens a cloud session on the issue. Paste the routine's fire URL and token; leave a {noun} blank to skip it. Prompt is added to every run from that {noun}, and a task's Description is added to its own run.</p>
    <table class="routines">
      <thead><tr><th>Board</th><th>Repo</th><th>Fire URL</th><th>Prompt</th><th>Token</th><th></th></tr></thead>
      <tbody>
        {#each data.routines as b (b.boardId)}
          {@const d = drafts[b.boardId]}
          {#if d}<tr>
            <td class="bname">{b.boardName}</td>
            <td data-l="Repo"><input bind:value={d.repo} placeholder="owner/repo" aria-label="Repo" /></td>
            <td data-l="Fire URL"><input class="url" bind:value={d.fireUrl} placeholder="https://api.anthropic.com/v1/claude_code/routines/…/fire" aria-label="Fire URL" /></td>
            <td data-l="Prompt"><textarea rows="1" bind:value={d.prompt} placeholder="extra instructions (optional)" aria-label="Prompt"></textarea></td>
            <td data-l="Token"><input type="password" autocomplete="off" bind:value={d.token} placeholder={b.hasToken ? "saved" : "token"} aria-label="Token" /></td>
            <td class="acts">
              <button class="btn" onclick={() => save(b.boardId)}>Save</button>
              {#if b.repo}<button class="btn" onclick={() => remove(b.boardId)}>Remove</button>{/if}
              {#if rErr[b.boardId]}<span class="err">{rErr[b.boardId]}</span>{/if}
            </td>
          </tr>{/if}
        {/each}
      </tbody>
    </table>
  </div>
</Shell>

<style>
  .pagebody { padding: 4px 20px 40px; }
  h2.lbl { margin: 18px 0 6px; font-weight: normal; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th { text-align: left; font: 10px var(--mono); text-transform: uppercase; color: #888; padding: 4px 8px; border-bottom: 1px solid #ddd; }
  td { padding: 5px 8px; border-bottom: 1px solid #eee; white-space: nowrap; }
  td.title { white-space: normal; width: 40%; }
  .mono, .tag, .ci { font-family: var(--mono); font-size: 12px; }
  .dim, .empty { color: #888; }
  .tag { margin-left: 6px; color: #888; }
  .ci.passing { color: #2e8b3d; }
  .ci.failing { color: #c8372d; }
  .ci.running { color: #c58a00; }
  .err { color: #c8372d; font-size: 12px; }
  a { color: inherit; }
  .routines textarea { font: 12px var(--mono); border: 1px solid #ccc; border-radius: 4px; padding: 3px 6px; width: 100%; min-width: 200px; background: none; color: var(--ink); resize: vertical; field-sizing: content; max-height: 12em; }
  .routines input { font: 12px var(--mono); border: 1px solid #ccc; border-radius: 4px; padding: 3px 6px; width: 140px; background: none; color: var(--ink); }
  .routines input.url { width: 100%; min-width: 280px; }
  .hint-r { margin: 0 0 8px; font-size: 12px; color: #666; max-width: 640px; }
  /* Phones: each board's routine is a small stacked form. */
  @media (max-width: 720px) {
    .pagebody { padding: 4px 12px 40px; }
    .routines thead { display: none; }
    .routines tr { display: grid; gap: 6px; padding: 10px 0; border-bottom: 1px solid #ddd; }
    .routines td { display: block; border: 0; padding: 0; white-space: normal; position: static; }
    .routines td.bname { font-weight: 600; }
    .routines td[data-l]::before { content: attr(data-l); display: block; font: 10px var(--mono); text-transform: uppercase; color: #888; margin-bottom: 2px; }
    .routines input, .routines input.url, .routines textarea { width: 100%; min-width: 0; font-size: 16px; padding: 8px; }
  }
  .routines td.acts { display: flex; gap: 6px; align-items: center; }
</style>
