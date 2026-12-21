<script lang="ts">
  import { tick } from "svelte";
  import { page } from "$app/state";
  import { goto, invalidateAll } from "$app/navigation";
  import Shell from "#lib/components/Shell.svelte";
  import Unavailable from "#lib/components/Unavailable.svelte";
  import Cell from "#lib/components/cells/Cell.svelte";
  import ColumnHead from "#lib/components/cells/ColumnHead.svelte";
  import AddColumn from "#lib/components/cells/AddColumn.svelte";
  import Attachments from "#lib/components/cells/Attachments.svelte";
  import { linkedIds, progress, short, type CellCtx } from "#lib/components/cells/meta";
  import { send } from "#lib/components/api";
  import ViewTools from "#lib/components/ViewTools.svelte";
  import SortBtn from "#lib/components/SortBtn.svelte";
  import { view, fieldKey, fieldText, matches, sortRows, type SortKey } from "#lib/components/rowview.svelte";
  import type { Column, FieldValue, Task, TaskStatus } from "#lib/sheets";
  import type { Nav } from "#lib/accounts/sheets";
  import type { PageProps } from "./$types";

  let { data }: PageProps = $props();

  const NEXT: Record<TaskStatus, TaskStatus> = { todo: "doing", doing: "done", done: "todo" };
  const nav = $derived(page.data.nav as Nav | null);
  const boards = $derived(nav?.boards ?? []);

  // Local copies, reset whenever the page data reloads.
  let tasks = $derived(data.unavailable ? [] : data.tasks);
  let columns = $derived(data.unavailable ? [] : data.columns);
  let errors = $state<Record<string, string>>({});
  let starting = $state<Record<string, boolean>>({});

  const items = $derived(data.unavailable ? [] : data.items);
  const itemById = $derived(new Map(items.map((i) => [i.id, i])));
  const relCols = $derived(columns.filter((c) => c.type === "relation"));
  const ctx = $derived<CellCtx>({
    people: data.unavailable ? [] : data.people,
    boards,
    items,
    rollup: (id) => {
      const t = tasks.find((x) => x.id === id);
      const linked = linkedIds(id, t?.fields, relCols, []);
      return progress(tasks.filter((x) => x.itemId && linked.has(x.itemId)));
    },
  });

  const CHIPS = [
    { id: "open", label: "Open" },
    { id: "due", label: "Due ≤ today" },
    { id: "doing", label: "Doing" },
    { id: "github", label: "GitHub" },
  ];
  const STATUS_ORDER: Record<TaskStatus, number> = { todo: 0, doing: 1, done: 2 };
  const today = new Date().toLocaleDateString("en-CA");
  const keyOf = (t: Task, k: string): SortKey => {
    if (k === "title") return t.title.toLowerCase();
    if (k === "status") return STATUS_ORDER[t.status];
    if (k === "due") return t.due;
    if (k === "hard") return t.hardDue;
    if (k === "people") return t.people.join(", ").toLowerCase() || null;
    const c = columns.find((x) => x.id === k);
    return c ? fieldKey(c, t.fields[c.id]) : null;
  };
  const shown = $derived.by(() => {
    const chips = view.chips;
    const q = view.q;
    let out = tasks.filter(
      (t) =>
        (!chips.has("open") || t.status !== "done") &&
        (!chips.has("doing") || t.status === "doing") &&
        (!chips.has("github") || !!t.github) &&
        (!chips.has("due") || (t.status !== "done" && [t.due, t.hardDue].some((d) => d && d <= today))) &&
        matches(q, [t.title, t.notes, ...t.people, ...t.attachments.map((a) => a.name), ...Object.values(t.fields).map(fieldText)].join(" ")),
    );
    const s = view.sort;
    if (s) out = sortRows(out, (t) => keyOf(t, s.key), s.dir);
    return out;
  });

  // Open tasks first, done ones in their own section below (folded until opened); both grouped by board.
  // A group's meter counts all its shown tasks, done ones too.
  // A task on a task's own board groups with that board's parent.
  const home = $derived(new Map(boards.flatMap((b) => [[b.id, b.id] as const, ...(b.taskBoards ?? []).map((x) => [x.id, b.id] as const)])));
  const groupsOf = (list: Task[]) => {
    const at = (t: Task) => (t.boardId ? home.get(t.boardId) : undefined);
    const out = boards
      .map((b) => ({ id: b.id as string | null, name: b.name, color: b.color, tasks: list.filter((t) => at(t) === b.id), all: shown.filter((t) => at(t) === b.id) }))
      .filter((g) => g.tasks.length);
    const loose = list.filter((t) => !at(t));
    if (loose.length) out.push({ id: null, name: "Loose", color: "transparent", tasks: loose, all: shown.filter((t) => !at(t)) });
    return out;
  };
  const openGroups = $derived(groupsOf(shown.filter((t) => t.status !== "done")));
  const doneTasks = $derived(shown.filter((t) => t.status === "done"));
  const doneGroups = $derived(groupsOf(doneTasks));
  let showDone = $state(false);

  // Board groups folded to one row ("" is Loose); kept in a cookie so the server renders them folded.
  let folded = $derived(data.unavailable ? [] : data.folded);
  function toggleFold(id: string | null) {
    const k = id ?? "";
    folded = folded.includes(k) ? folded.filter((x) => x !== k) : [...folded, k];
    document.cookie = `cb-tasks-folded=${encodeURIComponent(JSON.stringify(folded))}; path=/tasks; max-age=31536000; samesite=lax`;
  }
  const span = $derived(10 + columns.length);

  const replace = (t: Task) => (tasks = tasks.map((x) => (x.id === t.id ? t : x)));
  const fail = (id: string, e: unknown) => (errors = { ...errors, [id]: e instanceof Error ? e.message : "Couldn't save." });

  async function patch(t: Task, body: Record<string, unknown>, local: Partial<Task>, refreshNav = false) {
    replace({ ...t, ...local });
    try {
      replace((await send("PATCH", `/api/tasks/${encodeURIComponent(t.id)}`, body)) as Task);
      if (errors[t.id]) errors = { ...errors, [t.id]: "" };
      if (refreshNav) invalidateAll();
    } catch (e) {
      fail(t.id, e);
    }
  }

  function setField(t: Task, colId: string, v: FieldValue | null) {
    const fields = { ...t.fields };
    if (v == null) delete fields[colId];
    else fields[colId] = v;
    patch(t, { fields: { [colId]: v } }, { fields });
  }

  async function addTask(boardId: string | null) {
    try {
      const t = (await send("POST", "/api/tasks", { title: "New task", boardId })) as Task;
      tasks = [...tasks, t];
      await tick();
      const el = document.querySelector<HTMLInputElement>(`[data-task-title="${t.id}"]`);
      el?.focus();
      el?.select();
      invalidateAll();
    } catch (e) {
      alert(e instanceof Error ? e.message : "Couldn't add the task.");
    }
  }

  // Every task has its own board, made the first time it's opened.
  async function openBoard(t: Task) {
    try {
      const { boardId } = (await send("POST", `/api/tasks/${encodeURIComponent(t.id)}/board`)) as { boardId: string };
      await goto(`/b/${encodeURIComponent(boardId)}`);
      invalidateAll();
    } catch (e) {
      fail(t.id, e);
    }
  }

  async function removeTask(t: Task) {
    if (!confirm(`Delete “${t.title}”?`)) return;
    tasks = tasks.filter((x) => x.id !== t.id);
    try {
      await send("DELETE", `/api/tasks/${encodeURIComponent(t.id)}`);
      invalidateAll();
    } catch (e) {
      tasks = [...tasks, t];
      alert(e instanceof Error ? e.message : "Couldn't delete the task.");
    }
  }

  async function start(t: Task) {
    starting = { ...starting, [t.id]: true };
    errors = { ...errors, [t.id]: "" };
    try {
      replace((await send("POST", `/api/tasks/${encodeURIComponent(t.id)}/start`)) as Task);
    } catch (e) {
      fail(t.id, e);
    } finally {
      starting = { ...starting, [t.id]: false };
    }
  }

  function addOption(c: Column, opt: string) {
    const options = [...new Set([...c.options, opt])];
    columns = columns.map((x) => (x.id === c.id ? { ...x, options } : x));
    send("PATCH", `/api/columns/${encodeURIComponent(c.id)}`, { options }).catch(() => {});
  }

  const onColumn = (id: string, c: Column | null) =>
    (columns = c ? columns.map((x) => (x.id === id ? c : x)) : columns.filter((x) => x.id !== id));

  // Pinned to: loose, a board's list, a to-do card (shown under the card it's tied to),
  // or a card with no to-do yet (pinning makes one beside it, tied by string).
  const ties = $derived(data.unavailable ? [] : data.ties);
  const cardOf = $derived(new Map(ties.map((x) => [x.todo, x.card])));
  const PINNABLE = new Set(["card", "note", "contact", "todo"]);
  const todoLabel = (id: string) => {
    const c = cardOf.get(id);
    const own = short(itemById.get(id)?.label ?? "To do");
    return c ? `${short(itemById.get(c)?.label ?? "")} › ${own}` : own;
  };
  const pinGroups = $derived.by(() => {
    const tied = new Set(ties.map((x) => x.card));
    return boards.map((b) => {
      const its = items.filter((i) => i.boardId === b.id && PINNABLE.has(i.kind));
      const opts = [
        ...its.filter((i) => i.kind === "todo").map((i) => ({ v: `i:${i.id}`, label: todoLabel(i.id) })),
        ...its.filter((i) => i.kind !== "todo" && !tied.has(i.id)).map((i) => ({ v: `i:${i.id}`, label: `${short(i.label)} › + new to-do` })),
      ].sort((a, z) => a.label.localeCompare(z.label));
      return { id: b.id, name: b.name, opts };
    });
  });
  let picking = $state<string | null>(null);
  const pinValue = (t: Task) => (t.itemId ? `i:${t.itemId}` : t.boardId ? `b:${t.boardId}` : "");
  const pinLabel = (t: Task) => {
    const it = t.itemId ? itemById.get(t.itemId) : undefined;
    if (it) return it.kind === "todo" ? todoLabel(it.id) : short(it.label);
    return boards.find((b) => b.id === t.boardId)?.name ?? "loose";
  };

  async function pin(t: Task, v: string) {
    picking = null;
    if (v === pinValue(t)) return;
    const id = v.slice(2);
    const body = !v ? { boardId: null } : v.startsWith("b:") ? { boardId: id } : { boardId: itemById.get(id)?.boardId, cardId: id };
    try {
      replace((await send("POST", `/api/tasks/${encodeURIComponent(t.id)}/pin`, body)) as Task);
      invalidateAll();
    } catch (e) {
      fail(t.id, e);
    }
  }

  const ghRepo = (t: Task) => `https://github.com/${t.github?.repo}`;
</script>

<svelte:head><title>Tasks</title></svelte:head>

<Shell>
  <header class="pagehead"><h1>Tasks</h1><ViewTools chips={CHIPS} label="Search tasks" /></header>
  {#if data.unavailable}
    <Unavailable />
  {:else}
    <div class="pagebody">
      <table class="sh">
        <thead>
          <tr>
            <th class="sh-w"><SortBtn key="status" /></th>
            <th><SortBtn key="title" label="Task" /></th>
            <th>Description</th>
            <th>Attachments</th>
            {#each columns as c (c.id)}<th><ColumnHead col={c} onchanged={(n) => onColumn(c.id, n)} /><SortBtn key={c.id} /></th>{/each}
            <th class="sh-w"><AddColumn scope="tasks" oncreated={(c) => (columns = [...columns, c])} /></th>
            <th>GitHub · Claude</th>
            <th><SortBtn key="due" label="Due" /></th>
            <th><SortBtn key="hard" label="Hard stop" /></th>
            <th><SortBtn key="people" label="People" /></th>
            <th>Pinned to</th>
          </tr>
        </thead>
        <tbody>
          {#snippet section(groups: typeof openGroups)}
          {#each groups as g (g.id ?? "")}
            {@const pct = progress(g.all) ?? 0}
            {@const shut = folded.includes(g.id ?? "")}
            <tr class="sh-group">
              <td><span class="dot" style:background={g.color}></span></td>
              <td colspan={span}>
                <button class="gfold" aria-expanded={!shut} aria-label="{shut ? 'Expand' : 'Collapse'} {g.name}"
                  title={shut ? "Expand" : "Collapse"} onclick={() => toggleFold(g.id)}>{shut ? "▸" : "▾"}</button>
                {#if g.id}<a class="glink" href="/b/{encodeURIComponent(g.id)}">{g.name}</a>{:else}{g.name}{/if}
                {#if shut}<span class="lbl">· {g.tasks.length}</span>{/if}
                <span class="sh-meter"><i style:width="{pct}%"></i></span><span class="lbl">{pct}%</span>
                <button class="gadd" onclick={() => addTask(g.id)}>+ task</button>
              </td>
            </tr>
            {#each shut ? [] : g.tasks as t (t.id)}
              {@const it = t.itemId ? itemById.get(t.itemId) : undefined}
              <tr class="sh-row">
                <td>
                  <button class="sh-bullet {t.status}" title="{t.status}: click to advance"
                    aria-label="Status {t.status}" onclick={() => patch(t, { status: NEXT[t.status] }, { status: NEXT[t.status] }, true)}></button>
                </td>
                <td>
                  <div class="title">
                    <input class="sh-in" class:sh-done={t.status === "done"} data-task-title={t.id} value={t.title}
                      onchange={(e) => { const v = e.currentTarget.value.trim(); if (v && v !== t.title) patch(t, { title: v }, { title: v }); else e.currentTarget.value = t.title; }}
                      onkeydown={(e) => e.key === "Enter" && e.currentTarget.blur()} />
                    <button class="sh-open" title="Open this task's board" onclick={() => openBoard(t)}>open ⤢</button>
                    <button class="sh-x" title="Delete task" onclick={() => removeTask(t)}>×</button>
                  </div>
                  {#if errors[t.id]}<div class="err">{errors[t.id]}</div>{/if}
                </td>
                <td class="cf">
                  <textarea class="desc" rows="1" maxlength="8192" placeholder="—" value={t.notes}
                    onchange={(e) => { const v = e.currentTarget.value; if (v !== t.notes) patch(t, { notes: v }, { notes: v }); }}></textarea>
                </td>
                <td class="cf">
                  <Attachments value={t.attachments} uploadBoard={t.boardId}
                    onchange={(attachments) => patch(t, { attachments }, { attachments })} />
                </td>
                {#each columns as c (c.id)}
                  <td class="cf">
                    <Cell col={c} value={t.fields[c.id]} ctx={{ ...ctx, uploadBoard: t.boardId ?? boards[0]?.id }} recId={t.id} recBoard={t.boardId}
                      onchange={(v) => setField(t, c.id, v)} onaddoption={(o) => addOption(c, o)} />
                  </td>
                {/each}
                <td></td>
                <td>
                  {#if t.github}
                    {@const gh = t.github}
                    <div class="gh">
                      {#if gh.issue}<a class="sh-chip" href="{ghRepo(t)}/issues/{gh.issue}" target="_blank" rel="noopener noreferrer">#{gh.issue}</a>{/if}
                      {#if gh.pr}<a class="sh-chip" href={gh.url ?? `${ghRepo(t)}/pull/${gh.pr}`} target="_blank" rel="noopener noreferrer">PR #{gh.pr}{gh.draft ? " draft" : ""}{gh.state === "merged" ? " merged" : ""}</a>{/if}
                      {#if gh.ci}<span class="sh-tag ci-{gh.ci}">CI {gh.ci}</span>{/if}
                      {#if gh.review}<span class="sh-tag">{gh.review}</span>{/if}
                      {#if gh.issue && !gh.pr}
                        <button class="start" disabled={starting[t.id]} onclick={() => start(t)}>{starting[t.id] ? "Starting…" : "▶ Start"}</button>
                      {/if}
                    </div>
                  {/if}
                </td>
                <td class="cf">
                  <input type="date" class="sh-date" class:empty={!t.due} value={t.due ?? ""}
                    onchange={(e) => patch(t, { due: e.currentTarget.value || null }, { due: e.currentTarget.value || null })} />
                </td>
                <td class="cf">
                  <input type="date" class="sh-date hard" class:empty={!t.hardDue} value={t.hardDue ?? ""}
                    onchange={(e) => patch(t, { hardDue: e.currentTarget.value || null }, { hardDue: e.currentTarget.value || null })} />
                </td>
                <td class="people">
                  {#each t.people as p (p)}
                    <span class="sh-chip person">{p}<button class="sh-x" title="Remove" onclick={() => { const people = t.people.filter((x) => x !== p); patch(t, { people }, { people }); }}>×</button></span>
                  {/each}
                  <select class="sh-adder" value="" onchange={(e) => { const v = e.currentTarget.value; e.currentTarget.value = ""; if (v && !t.people.includes(v)) { const people = [...t.people, v]; patch(t, { people }, { people }); } }}>
                    <option value="">+</option>
                    {#each ctx.people.filter((p) => !t.people.includes(p)) as p (p)}<option value={p}>{p}</option>{/each}
                  </select>
                </td>
                <td class="pinned">
                  {#if picking === t.id}
                    <!-- svelte-ignore a11y_autofocus -->
                    <select class="sh-adder" autofocus value={pinValue(t)} onchange={(e) => pin(t, e.currentTarget.value)} onblur={() => (picking = null)}>
                      <option value="">Loose</option>
                      {#each pinGroups as g (g.id)}
                        <optgroup label={g.name}>
                          <option value="b:{g.id}">{g.name}: board list</option>
                          {#each g.opts as o (o.v)}<option value={o.v}>{o.label}</option>{/each}
                        </optgroup>
                      {/each}
                    </select>
                  {:else}
                    <button class={t.boardId ? "sh-chip" : "sh-kind"} title="Pin to a board or card" onclick={() => (picking = t.id)}>{pinLabel(t)}</button>
                    {#if it}<a class="go" title="Open on its board" href="/b/{encodeURIComponent(it.boardId)}?item={encodeURIComponent(it.id)}">↗</a>{/if}
                  {/if}
                </td>
              </tr>
            {/each}
          {/each}
          {/snippet}
          {@render section(openGroups)}
          {#if doneTasks.length}
            <tr class="sh-group done-head">
              <td></td>
              <td colspan={span}><button class="gadd fold" aria-expanded={showDone} onclick={() => (showDone = !showDone)}>{showDone ? "▾" : "▸"} Done · {doneTasks.length}</button></td>
            </tr>
            {#if showDone}{@render section(doneGroups)}{/if}
          {/if}
        </tbody>
      </table>
      {#if tasks.length && !shown.length}<p class="none">No tasks match this view.</p>{/if}
      <div class="sh-add"><button onclick={() => addTask(null)}>+ Add task</button></div>
    </div>
  {/if}
</Shell>

<style>
  .dot { display: inline-block; width: 8px; height: 8px; border-radius: 2px; }
  .glink { color: inherit; text-decoration: none; }
  .glink:hover { text-decoration: underline; }
  .gadd { margin-left: 14px; background: none; border: 0; padding: 0; font: 11px var(--mono); color: #888; cursor: pointer; }
  .gadd:hover { color: var(--ink); }
  .fold { margin-left: 0; font-size: 12px; }
  .gfold { border: 0; background: none; padding: 0 4px 0 0; font: inherit; font-size: 12px; color: inherit; cursor: pointer; opacity: 0.6; }
  .gfold:hover { opacity: 1; }
  .title { display: flex; align-items: center; gap: 4px; min-width: 220px; }
  .none { padding: 14px 20px; color: #888; }
  .err { color: #c4302b; font: 11px var(--mono); margin-top: 3px; }
  .gh { display: flex; flex-wrap: wrap; gap: 3px; align-items: center; min-width: 150px; }
  .gh .sh-chip { margin: 0; }
  .ci-failing { background: #ffe1dc; }
  .ci-running { background: #fff3cf; }
  .ci-passing { background: #e1f5d6; }
  .start { font: 11px var(--mono); border: 1px solid var(--ink); border-radius: 99px; padding: 0 8px; background: var(--ink); color: #fff; cursor: pointer; white-space: nowrap; }
  .start:disabled { opacity: 0.5; }
  .people { min-width: 120px; }
  .pinned { white-space: nowrap; }
  .pinned button { cursor: pointer; }
  .pinned button.sh-kind { background: none; border: 0; padding: 0; }
  .go { margin-left: 4px; color: #888; text-decoration: none; }
  .desc { display: block; width: 100%; min-width: 200px; max-height: 9em; border: 0; background: none; resize: none; font: 13px/1.4 var(--ui); color: inherit; padding: 0; field-sizing: content; outline: none; }
  .desc:focus { background: #fff; box-shadow: 0 0 0 1px var(--rule); }
</style>
