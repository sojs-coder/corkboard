<script lang="ts">
  import { page } from "$app/state";
  import { invalidateAll } from "$app/navigation";
  import Shell from "#lib/components/Shell.svelte";
  import Unavailable from "#lib/components/Unavailable.svelte";
  import Cell from "#lib/components/cells/Cell.svelte";
  import ColumnHead from "#lib/components/cells/ColumnHead.svelte";
  import AddColumn from "#lib/components/cells/AddColumn.svelte";
  import { linkedIds, progress, type CellCtx } from "#lib/components/cells/meta";
  import { send } from "#lib/components/api";
  import ViewTools from "#lib/components/ViewTools.svelte";
  import SortBtn from "#lib/components/SortBtn.svelte";
  import { view, fieldKey, fieldText, matches, sortRows, type SortKey } from "#lib/components/rowview.svelte";
  import { contactKey } from "#lib/contacts";
  import type { Column, FieldValue, Fields } from "#lib/sheets";
  import type { Nav } from "#lib/accounts/sheets";
  import type { PageProps } from "./$types";

  let { data }: PageProps = $props();

  let columns = $derived(data.unavailable ? [] : data.columns);
  let fields = $derived<Record<string, Fields>>(data.unavailable ? {} : data.fields);
  let err = $state("");

  const nav = $derived(page.data.nav as Nav | null);
  const list = $derived(data.unavailable ? [] : data.people);
  const tasks = $derived(data.unavailable ? [] : data.tasks);
  const relCols = $derived(columns.filter((c) => c.type === "relation"));
  const ctx = $derived<CellCtx>({
    people: list.map((p) => p.name),
    boards: nav?.boards ?? [],
    items: data.unavailable ? [] : data.items,
    rollup: (name) => {
      const linked = linkedIds(name, fields[contactKey(name)], relCols, []);
      return progress(tasks.filter((t) => t.itemId && linked.has(t.itemId)));
    },
  });

  const openTasks = $derived.by(() => {
    const m = new Map<string, typeof tasks>();
    for (const t of tasks)
      for (const p of t.people) {
        const k = contactKey(p);
        m.set(k, [...(m.get(k) ?? []), t]);
      }
    return m;
  });

  const CHIPS = [
    { id: "open", label: "Open tasks" },
    { id: "email", label: "Has email" },
  ];
  type Person = (typeof list)[number];
  const keyOf = (p: Person, k: string): SortKey => {
    if (k === "name") return p.name.toLowerCase();
    if (k === "role") return [p.contact.role, p.contact.company].filter(Boolean).join(", ").toLowerCase() || null;
    if (k === "email") return p.contact.email?.toLowerCase() || null;
    if (k === "open") return openTasks.get(contactKey(p.name))?.length || null;
    const c = columns.find((x) => x.id === k);
    return c ? fieldKey(c, fields[contactKey(p.name)]?.[c.id]) : null;
  };
  const shown = $derived.by(() => {
    const chips = view.chips;
    const q = view.q;
    let out = list.filter((p) => {
      const own = Object.values(fields[contactKey(p.name)] ?? {}).map(fieldText);
      return (
        (!chips.has("open") || !!openTasks.get(contactKey(p.name))?.length) &&
        (!chips.has("email") || !!p.contact.email) &&
        matches(q, [p.name, p.contact.role, p.contact.company, p.contact.email, p.contact.phone, ...own, ...p.boards.map((b) => b.name)].join(" "))
      );
    });
    const s = view.sort;
    if (s) out = sortRows(out, (p) => keyOf(p, s.key), s.dir);
    return out;
  });

  // Pick people, choose the name that stays, merge.
  let picked = $state<string[]>([]);
  let keep = $state("");
  $effect(() => { if (!picked.includes(keep)) keep = picked[0] ?? ""; });
  async function mergePicked() {
    if (!confirm(`Merge ${picked.join(", ")} into "${keep}"? Their cards, emails, tasks and column values all go to ${keep}.`)) return;
    try {
      await send("POST", "/api/people/merge", { names: picked, keep });
      picked = [];
      await invalidateAll();
    } catch (e) { err = (e as Error).message; }
  }

  async function mergeDupes() {
    if (!confirm(`Merge ${data.dupes} duplicate contact card${data.dupes === 1 ? "" : "s"}? Cards with the same name on one board become one, keeping every email, string and link.`)) return;
    try { await send("POST", "/api/people/merge"); await invalidateAll(); } catch (e) { err = (e as Error).message; }
  }

  async function setField(name: string, colId: string, v: FieldValue | null) {
    const k = contactKey(name);
    const cur = { ...(fields[k] ?? {}) };
    if (v == null) delete cur[colId];
    else cur[colId] = v;
    fields = { ...fields, [k]: cur };
    try {
      const r = (await send("PUT", "/api/people/fields", { name, fields: { [colId]: v } })) as { fields: Fields };
      fields = { ...fields, [k]: r.fields };
      err = "";
    } catch (e) {
      err = e instanceof Error ? e.message : "Couldn't save.";
    }
  }

  function addOption(c: Column, opt: string) {
    const options = [...new Set([...c.options, opt])];
    columns = columns.map((x) => (x.id === c.id ? { ...x, options } : x));
    send("PATCH", `/api/columns/${encodeURIComponent(c.id)}`, { options }).catch(() => {});
  }
  const onColumn = (id: string, c: Column | null) =>
    (columns = c ? columns.map((x) => (x.id === id ? c : x)) : columns.filter((x) => x.id !== id));
</script>

<svelte:head><title>People</title></svelte:head>

<Shell>
  <header class="pagehead">
    <h1>People</h1>
    {#if err}<span class="err">{err}</span>{/if}
    {#if !data.unavailable && data.dupes}<button class="btn" onclick={mergeDupes}>Merge {data.dupes} duplicate{data.dupes === 1 ? "" : "s"}</button>{/if}
    {#if picked.length > 1}
      <span class="mergebar">
        Merge {picked.length} into
        <select bind:value={keep} aria-label="Name to keep">{#each picked as n (n)}<option value={n}>{n}</option>{/each}</select>
        <button class="btn dark" onclick={mergePicked}>Merge</button>
        <button class="btn" onclick={() => (picked = [])}>Cancel</button>
      </span>
    {/if}
    <ViewTools chips={CHIPS} label="Search people" />
  </header>
  {#if data.unavailable}
    <Unavailable />
  {:else}
    <div class="pagebody">
      <table class="sh">
        <thead>
          <tr>
            <th class="pk"></th>
            <th><SortBtn key="name" label="Name" /></th>
            {#each columns as c (c.id)}<th><ColumnHead col={c} onchanged={(n) => onColumn(c.id, n)} /><SortBtn key={c.id} /></th>{/each}
            <th class="sh-w"><AddColumn scope="people" oncreated={(c) => (columns = [...columns, c])} /></th>
            <th><SortBtn key="role" label="Role" /></th>
            <th><SortBtn key="email" label="Email" /></th>
            <th>Phone</th>
            <th>Boards</th>
            <th><SortBtn key="open" label="Open tasks" /></th>
          </tr>
        </thead>
        <tbody>
          {#each shown as p (p.name)}
            {@const own = fields[contactKey(p.name)] ?? {}}
            {@const open = openTasks.get(contactKey(p.name)) ?? []}
            <tr class="sh-row">
              <td class="pk"><input type="checkbox" bind:group={picked} value={p.name} aria-label="Select {p.name}" /></td>
              <td class="name">
                {#if p.boards[0]}<a href="/b/{encodeURIComponent(p.boards[0].id)}?item={encodeURIComponent(p.boards[0].itemId)}">{p.name}</a>{:else}{p.name}{/if}
              </td>
              {#each columns as c (c.id)}
                <td class="cf">
                  <Cell col={c} value={own[c.id]} ctx={{ ...ctx, uploadBoard: p.boards[0]?.id }} recId={p.name}
                    onchange={(v) => setField(p.name, c.id, v)} onaddoption={(o) => addOption(c, o)} />
                </td>
              {/each}
              <td></td>
              <td class="muted">{[p.contact.role, p.contact.company].filter(Boolean).join(", ")}</td>
              <td>{#if p.contact.email}<a href="mailto:{p.contact.email}">{p.contact.email}</a>{/if}</td>
              <td>{#if p.contact.phone}<a href="tel:{p.contact.phone}">{p.contact.phone}</a>{/if}</td>
              <td>
                {#each p.boards as b (b.id)}
                  {@const color = nav?.boards.find((x) => x.id === b.id)?.color}
                  <a class="sh-chip" style:border-color={color} href="/b/{encodeURIComponent(b.id)}?item={encodeURIComponent(b.itemId)}">{b.name}</a>
                {/each}
              </td>
              <td title={open.map((t) => t.title).join("\n")}>
                {#if open.length}<a class="count" href="/tasks">{open.length}</a>{:else}<span class="sh-kind">—</span>{/if}
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
      {#if !list.length}<p class="empty">No contacts yet. Add a contact card to any board.</p>{/if}
    </div>
  {/if}
</Shell>

<style>
  .pk { width: 28px; padding-right: 0; }
  .mergebar { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 6px; font-size: 13px; }
  .mergebar select { font: inherit; padding: 4px 6px; border: 1px solid var(--rule); border-radius: 4px; background: none; max-width: 180px; }
  .err { color: #c4302b; font: 11px var(--mono); }
  td { white-space: nowrap; }
  td.cf { white-space: normal; }
  .name a { color: inherit; font-weight: 600; text-decoration: none; }
  .name a:hover { text-decoration: underline; }
  td a { color: inherit; }
  .muted { color: #555; }
  .count { font: 12px var(--mono); }
  .empty { padding: 20px; color: #888; }
</style>
