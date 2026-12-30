<script lang="ts">
  import type { Snippet } from "svelte";
  import { page } from "$app/state";
  import { afterNavigate, goto, invalidateAll } from "$app/navigation";
  import { BOARD_COLORS } from "#lib/sheets";
  import type { Nav } from "#lib/accounts/sheets";
  import { send } from "./api";

  // The app frame: sidebar of sheets and boards, page on the right.
  // On phones a page can put its own bar next to the menu button, and its own
  // view switcher at the top of the drawer. Desktop ignores both.
  type NavGroup = { label: string; items: { id: string; label: string; on?: boolean; ghost?: boolean; run: () => void }[] };
  let { children, focusMobile = false, mobileBar, mobileNav = [] }: { children: Snippet; focusMobile?: boolean; mobileBar?: Snippet; mobileNav?: NavGroup[] } = $props();
  const nav = $derived(page.data.nav as Nav | null);
  const path = $derived(page.url.pathname);
  const card = $derived(page.url.searchParams.get("card"));

  let naming = $state(false);
  let newName = $state("");

  // Phones: the sidebar is a drawer behind the menu button; any navigation closes it.
  let drawer = $state(false);
  afterNavigate(() => (drawer = false));

  const PAGES = [
    ["/today", "Today"],
    ["/tasks", "Tasks"],
    ["/tables", "Tables"],
    ["/sessions", "Sessions"],
    ["/people", "People"],
    ["/email", "Email"],
    ["/calendar", "Calendar"],
  ] as const;
  const count = (href: string) => (href === "/tasks" ? nav?.openTasks : href === "/people" ? nav?.people : undefined);

  async function createBoard() {
    const name = newName.trim();
    naming = false;
    newName = "";
    if (!name) return;
    const b = (await send("POST", "/api/boards", { name })) as { id: string };
    const color = BOARD_COLORS[(nav?.boards.length ?? 0) % BOARD_COLORS.length];
    await send("PATCH", `/api/boards/${encodeURIComponent(b.id)}`, { color }).catch(() => {});
    await goto(`/b/${encodeURIComponent(b.id)}`);
    await invalidateAll();
  }

  async function recolor(id: string, current: string) {
    const color = BOARD_COLORS[(BOARD_COLORS.indexOf(current) + 1) % BOARD_COLORS.length];
    await send("PATCH", `/api/boards/${encodeURIComponent(id)}`, { color });
    await invalidateAll();
  }
</script>

<svelte:window onkeydown={(e) => { if (e.key === "Escape" && drawer) drawer = false; }} />

<div class="shell" class:focusMobile>
  <header class="mbar">
    <button class="burger" aria-label="Menu" aria-controls="side" aria-expanded={drawer} onclick={() => (drawer = !drawer)}><i></i><i></i><i></i></button>
    {#if mobileBar}{@render mobileBar()}{:else}<a class="brand" href="/tasks"><i></i>corkboard</a>{/if}
  </header>
  {#if drawer}<button class="scrim" aria-label="Close menu" onclick={() => (drawer = false)}></button>{/if}
  <nav class="side" id="side" class:open={drawer}>
    <a class="brand" href="/tasks"><i></i>corkboard</a>
    {#if mobileNav.length}
      <div class="mnav">
        {#each mobileNav as group (group.label)}
          <div class="lbl">{group.label}</div>
          {#each group.items as item (item.id)}
            <button class="nav" class:on={item.on} class:ghost={item.ghost} aria-current={item.on ? "page" : undefined}
              onclick={() => { drawer = false; item.run(); }}>{item.label}</button>
          {/each}
        {/each}
        <div class="lbl">Pages</div>
      </div>
    {/if}
    {#each PAGES.filter(([href]) => href !== "/tables" || page.data.hasTables) as [href, label] (href)}
      <a class="nav" class:on={path === href} class:here={path === "/tables" && href === path} {href}>{label}{#if count(href) != null}<small>{count(href)}</small>{/if}</a>
    {/each}
    <div class="lbl">Boards</div>
    {#each nav?.boards ?? [] as b (b.id)}
      {@const here = path === `/b/${b.id}`}
      <a class="nav" class:on={here && card == null} href="/b/{encodeURIComponent(b.id)}">
        <button class="dot" style:background={b.color} title="Change color" aria-label="Change {b.name}'s color"
          onclick={(e) => { e.preventDefault(); e.stopPropagation(); recolor(b.id, b.color); }}></button>
        {b.name}
      </a>
      {#each b.sections as s (s.card)}
        <a class="nav chain" class:on={here && card === s.card} href="/b/{encodeURIComponent(b.id)}?card={encodeURIComponent(s.card)}">⌁ {s.name}<small>{s.size}</small></a>
      {/each}
      {#each b.taskBoards ?? [] as t (t.id)}
        <a class="nav chain" class:on={path === `/b/${t.id}`} href="/b/{encodeURIComponent(t.id)}">◦ {t.name}</a>
      {/each}
    {/each}
    {#if naming}
      <!-- svelte-ignore a11y_autofocus -->
      <input class="newboard" placeholder="Board name" bind:value={newName} autofocus
        onkeydown={(e) => { if (e.key === "Enter") createBoard(); if (e.key === "Escape") naming = false; }}
        onblur={createBoard} />
    {:else}
      <button class="nav ghost" onclick={() => (naming = true)}>+ New board</button>
    {/if}
    <div class="foot"><a class="nav" class:on={path === "/account"} href="/account">Account</a></div>
  </nav>
  <main class="page">{@render children()}</main>
</div>

<style>
  .shell { position: fixed; inset: 0; display: grid; grid-template-columns: 220px 1fr; background: var(--panel); color: var(--ink); font-family: "Manrope", system-ui, sans-serif; }
  .side { border-right: 1px solid var(--rule); padding: 16px 10px; overflow: auto; display: flex; flex-direction: column; gap: 1px; font-size: 14px; }
  .brand { display: flex; align-items: center; gap: 8px; font-weight: 700; margin: 0 8px 14px; color: inherit; text-decoration: none; }
  .brand i { width: 10px; height: 10px; border-radius: 50%; background: #c4302b; }
  .lbl { font: 10px var(--mono); text-transform: uppercase; letter-spacing: 0.04em; color: #888; margin: 18px 8px 6px; }
  .nav { display: flex; align-items: center; gap: 8px; padding: 6px 8px; border-radius: 6px; color: inherit; text-decoration: none; background: none; border: 0; font: inherit; text-align: left; cursor: pointer; }
  .nav:hover { background: #efefeb; }
  .nav.on { background: var(--ink); color: #fff; }
  .nav small { margin-left: auto; font: 10px var(--mono); color: #888; }
  .nav.on small { color: #bbb; }
  .nav.chain { padding-left: 26px; font-size: 13px; }
  .nav.ghost { color: #888; font-size: 13px; }
  .dot { width: 9px; height: 9px; border-radius: 2px; border: 0; padding: 0; flex: none; cursor: pointer; }
  .newboard { margin: 2px 8px; border: 0; border-bottom: 1px solid var(--ink); background: none; padding: 5px 0; font: inherit; outline: none; }
  .foot { margin-top: auto; padding-top: 12px; }
  .page { position: relative; overflow: hidden; display: flex; flex-direction: column; min-width: 0; }
  .mbar, .scrim, .mnav { display: none; }

  @media (max-width: 720px) {
    .shell { grid-template-columns: minmax(0, 1fr); grid-template-rows: auto minmax(0, 1fr); }
    .mbar { display: flex; align-items: center; gap: 4px; padding: 0 8px; padding-top: env(safe-area-inset-top); border-bottom: 1px solid var(--rule); }
    .shell.focusMobile { grid-template-rows: minmax(0, 1fr); }
    .focusMobile .mbar { display: none; }
    .mbar .brand { margin: 0; }
    .mnav { display: flex; flex-direction: column; gap: 1px; margin-bottom: 4px; }
    .mnav .lbl:first-child { margin-top: 0; }
    .mnav ~ .here { display: none; }
    .burger { width: 44px; height: 44px; display: grid; place-content: center; gap: 4px; background: none; border: 0; padding: 0; cursor: pointer; }
    .burger i { display: block; width: 18px; height: 2px; background: var(--ink); }
    .scrim { display: block; position: fixed; inset: 0; z-index: 60; background: #0004; border: 0; padding: 0; }
    .side { position: fixed; top: 0; bottom: 0; left: 0; z-index: 61; width: min(280px, 85vw); background: var(--panel); border-right: 1px solid var(--ink);
      padding-top: calc(16px + env(safe-area-inset-top)); padding-bottom: calc(16px + env(safe-area-inset-bottom));
      transform: translateX(-100%); visibility: hidden; transition: transform 0.2s ease, visibility 0s 0.2s; }
    .side.open { transform: none; visibility: visible; transition: transform 0.2s ease; box-shadow: 0 0 40px #0003; }
    .nav { min-height: 40px; font-size: 15px; }
    .nav.chain { font-size: 14px; }
    .dot { width: 16px; height: 16px; border-radius: 4px; }
  }
  @media (prefers-reduced-motion: reduce) {
    .side, .side.open { transition: none; }
  }
</style>
