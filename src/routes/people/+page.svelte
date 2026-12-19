<script lang="ts">
  import Unavailable from "#lib/components/Unavailable.svelte";
  import type { PageProps } from "./$types";

  let { data }: PageProps = $props();
  let q = $state("");

  const href = (u: string) => (/^https?:\/\//i.test(u) ? u : `https://${u}`);
  const shown = $derived.by(() => {
    if (data.unavailable) return [];
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return data.people;
    return data.people.filter((p) => {
      const hay = [p.name, ...Object.values(p.contact).flat().map((v) => (typeof v === "string" ? v : `${v.label} ${v.value}`)), ...p.boards.map((b) => b.name)]
        .join(" ")
        .toLowerCase();
      return words.every((w) => hay.includes(w));
    });
  });
</script>

<svelte:head><title>People</title></svelte:head>

{#if data.unavailable}
  <Unavailable />
{:else}
  <main class="people">
    <header>
      <a href="/">← Boards</a>
      <h1>People</h1>
      <span class="count">{shown.length}</span>
      <input type="search" placeholder="Search" bind:value={q} aria-label="Search people" />
    </header>
    {#if !data.people.length}
      <p class="empty">No contacts yet. Add a contact card to any board.</p>
    {:else}
      <table>
        <thead>
          <tr><th>Name</th><th>Role</th><th>Company</th><th>Email</th><th>Phone</th><th>Website</th><th>Boards</th><th>Notes</th></tr>
        </thead>
        <tbody>
          {#each shown as p (p.name)}
            <tr>
              <td class="name">{p.name}</td>
              <td>{p.contact.role}</td>
              <td>{p.contact.company}</td>
              <td>{#if p.contact.email}<a href="mailto:{p.contact.email}">{p.contact.email}</a>{/if}</td>
              <td>{#if p.contact.phone}<a href="tel:{p.contact.phone}">{p.contact.phone}</a>{/if}</td>
              <td>{#if p.contact.website}<a href={href(p.contact.website)} target="_blank" rel="noopener noreferrer">{p.contact.website.replace(/^https?:\/\/(www\.)?/i, "")}</a>{/if}</td>
              <td class="boards">
                {#each p.boards as b (b.id)}<a href="/b/{encodeURIComponent(b.id)}">{b.name}</a>{/each}
              </td>
              <td class="notes" title={p.contact.description}>{p.contact.description.split("\n")[0]}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    {/if}
  </main>
{/if}

<style>
  .people {
    position: fixed;
    inset: 0;
    overflow: auto;
    background: var(--panel);
    color: var(--ink);
    font-family: var(--type);
  }
  header {
    position: sticky;
    top: 0;
    left: 0;
    display: flex;
    align-items: center;
    gap: 16px;
    padding: 14px 20px;
    background: var(--panel);
    border-bottom: 1px solid var(--ink);
  }
  header a { color: #888; font: 12px var(--mono); text-decoration: none; }
  h1 { margin: 0; font-size: 18px; }
  .count { font: 10px var(--mono); color: #888; }
  input {
    margin-left: auto;
    width: min(320px, 50vw);
    border: 0;
    border-bottom: 1px solid var(--rule);
    background: none;
    padding: 6px 0;
    font: inherit;
    outline: none;
  }
  input:focus { border-bottom-color: var(--ink); }
  table { border-collapse: collapse; width: 100%; font-size: 14px; }
  th {
    position: sticky;
    top: 53px;
    background: var(--panel);
    text-align: left;
    font: 10px var(--mono);
    text-transform: uppercase;
    color: #888;
    padding: 10px 12px;
    border-bottom: 1px solid var(--rule);
  }
  td { padding: 10px 12px; border-bottom: 1px solid var(--rule); vertical-align: top; white-space: nowrap; }
  tr:hover td { background: #f0f0ec; }
  td.name { font-weight: 600; }
  td a { color: inherit; }
  .boards a {
    display: inline-block;
    margin-right: 6px;
    padding: 1px 8px;
    border: 1px solid var(--rule);
    border-radius: 99px;
    font: 11px var(--mono);
    text-decoration: none;
  }
  .boards a:hover { border-color: var(--ink); }
  .notes { max-width: 320px; overflow: hidden; text-overflow: ellipsis; color: #555; }
  .empty { padding: 20px; color: #888; }
</style>
