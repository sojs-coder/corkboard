<script lang="ts">
  import type { Item } from "#lib/types";
  import type { Task } from "#lib/sheets";
  import type { SessionRow } from "#lib/accounts/sessions";
  import { groupOf } from "#lib/codeSessions";
  import { PHOTO_SIZES } from "#lib/photoSizes";
  import Rich from "./Rich.svelte";
  import { linkParts, splitTitle, todoParts } from "./text";

  let {
    item,
    selected,
    stringFrom,
    fileBase,
    scale,
    onOpenContact,
    onCopyEmail,
    dim = false,
    tasks = [],
    tags = [],
    sessions = [],
  }: {
    item: Item;
    selected: boolean;
    stringFrom: boolean;
    fileBase: string;
    scale: number;
    onOpenContact: () => void;
    onCopyEmail: (email: string) => void;
    /** Outside the chain being looked at. */
    dim?: boolean;
    /** Tasks pinned to this item; a tap on a bullet advances it. */
    tasks?: Task[];
    /** Custom column values, shortened. */
    tags?: { text: string; cls?: string }[];
    /** For a Sessions card: the sessions it lists. */
    sessions?: SessionRow[];
  } = $props();

  const SESSION_LABEL = { running: "Running", review: "Needs review", done: "Done" } as const;
  const ago = (iso: string) => {
    const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
    return m < 60 ? `${m}m` : m < 1440 ? `${Math.round(m / 60)}h` : new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });
  };

  function extension(name?: string) {
    const m = name?.match(/\.([A-Za-z0-9]{1,6})$/);
    return m ? m[1].toUpperCase() : "FILE";
  }

  const cls = $derived(
    [
      "item",
      `item-${item.kind}`,
      item.kind === "note" ? `paper-${item.color}` : "",
      selected ? "selected" : "",
      stringFrom ? "string-from" : "",
      dim ? "dim" : "",
    ].join(" "),
  );

  const card = $derived(item.kind === "card" ? splitTitle(item.text) : null);
  const contactSummary = $derived.by(() => {
    const contact = item.contact;
    if (!contact) return null;
    for (const [key, label] of [["email", "Email"], ["phone", "Phone"], ["company", "Company"], ["role", "Role"], ["website", "Website"]] as const) {
      const value = contact[key].trim();
      if (value) return { label, value, email: key === "email" };
    }
    if (contact.description.trim()) return { label: "Description", value: contact.description.trim(), email: false };
    const custom = contact.custom.find((field) => field.value.trim());
    return custom ? { label: custom.label, value: custom.value.trim(), email: false } : null;
  });
</script>

<div
  class={cls}
  data-item-id={item.id}
  style:left="{item.x}px"
  style:top="{item.y}px"
  style:width="{item.w}px"
  style:height="{item.h}px"
  style:z-index={item.z}
  style:transform="rotate({item.rot}deg)"
>
  {#if card}
    <div class="card-title">{card.title || "Untitled"}</div>
    {#if card.body}
      <div class="card-body">
        <Rich text={card.body} />
      </div>
    {/if}
  {:else if item.kind === "contact"}
    <button class="contact-name" type="button" title="Double-click to open contact" onclick={(e) => e.detail === 0 && onOpenContact()}>
      {item.text || "Unnamed contact"}
    </button>
    {#if contactSummary}
      {@const summary = contactSummary}
      <div class="contact-email">
        <span title={summary.value}>{summary.email ? summary.value : `${summary.label}: ${summary.value}`}</span>
        <button data-contact-copy type="button" aria-label="Copy {summary.label}" onclick={() => onCopyEmail(summary.value)}>Copy</button>
      </div>
    {/if}
  {:else if item.kind === "photo"}
    {@const original = `${fileBase}/${item.fileId}`}
    {@const extent = Math.max(item.w - 20, item.h - 56) * scale}
    <img
      src={original}
      srcset={[1, 2, 3].map((density) => {
        const size = PHOTO_SIZES.find((size) => size >= extent * density);
        return `${size ? `${original}?photo=${size}` : original} ${density}x`;
      }).join(", ")}
      alt={item.text || item.fileName || "Photo"}
      loading="lazy"
      decoding="async"
      draggable={false}
      style:height="{item.h - 56}px"
    />
    <div class="caption">{item.text}</div>
  {:else if item.kind === "todo"}
    {@const todo = todoParts(item.text)}
    {@const done = todo.tasks.filter((t) => t.done).length + tasks.filter((t) => t.status === "done").length}
    <div class="card-title">{todo.title || "To do"}</div>
    {#if todo.tasks.length || tasks.length}
      <div class="todo-count">{done}/{todo.tasks.length + tasks.length} done</div>
      <ul class="todo-list">
        {#each todo.tasks as task (task.line)}
          <li class={task.done ? "done" : ""}>
            <span class="todo-box" data-todo-line={task.line} role="checkbox" aria-checked={task.done} aria-label={task.text}></span>
            <span class="todo-text">{task.text}</span>
          </li>
        {/each}
        {#each tasks as t (t.id)}
          <li class={t.status === "done" ? "done" : ""}>
            <span class="todo-box" class:doing={t.status === "doing"} data-task-id={t.id} role="checkbox" aria-checked={t.status === "done"} aria-label={t.title}></span>
            <span class="todo-text">{t.title}</span>
          </li>
        {/each}
      </ul>
    {:else}
      <span class="placeholder">Double-tap to add tasks</span>
    {/if}
  {:else if item.kind === "sessions"}
    {@const running = sessions.filter((s) => groupOf(s.task?.github) === "running").length}
    <div class="card-title">{item.text || "Sessions"}</div>
    <div class="todo-count">{sessions.length ? `${running} running · ${sessions.length} in all` : "No sessions yet"}</div>
    <ul class="sess-list">
      {#each sessions as s (s.id)}
        {@const grp = groupOf(s.task?.github)}
        {@const g = s.task?.github}
        <li data-session-id={s.id}>
          <span class="sess-dot {grp}"></span>
          <span class="sess-main">{SESSION_LABEL[grp]}<small>{g?.pr ? `PR #${g.pr}` : s.issue ? `issue #${s.issue}` : s.task?.title ?? ""} · {ago(s.createdAt)}</small></span>
          <span class="sess-open" aria-hidden="true">⤢</span>
        </li>
      {/each}
    </ul>
  {:else if item.kind === "link"}
    {@const link = linkParts(item.text)}
    {#if link.url}
      <div class="link-title" class:closed={item.closed}>{link.title || link.host}</div>
      <div class="link-host">{item.closed ? "✓ closed · " : "↗ "}{link.host}</div>
    {:else}
      <span class="placeholder">Double-tap to add a link</span>
    {/if}
  {:else if item.kind === "file"}
    <div class="file-ext">{extension(item.fileName)}</div>
    <div class="file-label">{item.text || item.fileName}</div>
  {:else}
    <div class="note-text">
      {#if item.text}<Rich text={item.text} />{:else}<span class="placeholder">Double-tap to write</span>{/if}
    </div>
  {/if}
  {#if selected}<span class="resize" data-resize aria-label="Resize"></span>{/if}
</div>
{#if tags.length || (item.kind !== "todo" && tasks.length)}
  <!-- Hangs under the item (which clips its own content), turning with it. -->
  <div
    class="extra"
    class:dim
    data-item-id={item.id}
    style:left="{item.x}px"
    style:top="{item.y + item.h - 1}px"
    style:width="{item.w}px"
    style:z-index={item.z}
    style:transform-origin="50% {13 - item.h}px"
    style:transform="rotate({item.rot}deg)"
  >
    {#if item.kind !== "todo"}
      {#each tasks as t (t.id)}
        <div class="tk">
          <span class="bullet {t.status}" data-task-id={t.id} role="checkbox" aria-checked={t.status === "done"} aria-label={t.title}></span>
          <span class:done={t.status === "done"}>{t.title}</span>
        </div>
      {/each}
    {/if}
    {#if tags.length}
      <div class="fx">{#each tags as t, k (k)}<span class="tag {t.cls ?? ''}">{t.text}</span>{/each}</div>
    {/if}
  </div>
{/if}

<style>
  .item.dim, .extra.dim { opacity: 0.3; }
  .extra { position: absolute; padding: 5px 9px 6px; background: #fffdf4; box-shadow: 1px 3px 6px rgba(0, 0, 0, 0.25); font: 13px/1.3 var(--ui); color: #222; cursor: pointer; }
  .tk { display: flex; gap: 6px; align-items: flex-start; margin: 2px 0; }
  .tk .done { text-decoration: line-through; color: #888; }
  .bullet { width: 13px; height: 13px; margin-top: 2px; border-radius: 50%; border: 1.5px solid #222; flex: none; cursor: pointer; }
  .bullet.doing { background: linear-gradient(90deg, #222 50%, transparent 50%); }
  .bullet.done { background: #222; }
  .todo-box.doing { background: linear-gradient(90deg, #4a3f36 50%, transparent 50%); }
  .fx { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 3px; padding-top: 4px; border-top: 1px dashed #0002; }
  .fx:first-child { margin-top: 0; padding-top: 0; border-top: 0; }
  .tag { font: 10px var(--mono); color: #444; padding: 1px 5px; border-radius: 3px; background: #0000000d; white-space: nowrap; max-width: 100%; overflow: hidden; text-overflow: ellipsis; }
</style>
