<script lang="ts">
  import type { Item } from "#lib/types";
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
  }: {
    item: Item;
    selected: boolean;
    stringFrom: boolean;
    fileBase: string;
    scale: number;
    onOpenContact: () => void;
    onCopyEmail: (email: string) => void;
  } = $props();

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
    {@const done = todo.tasks.filter((t) => t.done).length}
    <div class="card-title">{todo.title || "To do"}</div>
    {#if todo.tasks.length}
      <div class="todo-count">{done}/{todo.tasks.length} done</div>
      <ul class="todo-list">
        {#each todo.tasks as task (task.line)}
          <li class={task.done ? "done" : ""}>
            <span class="todo-box" data-todo-line={task.line} role="checkbox" aria-checked={task.done} aria-label={task.text}></span>
            <span class="todo-text">{task.text}</span>
          </li>
        {/each}
      </ul>
    {:else}
      <span class="placeholder">Double-tap to add tasks</span>
    {/if}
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
