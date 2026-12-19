<script lang="ts">
  import type { Item } from "#lib/types";
  import Rich from "./Rich.svelte";
  import { splitTitle } from "./text";

  let {
    item,
    selected,
    stringFrom,
    fileBase,
  }: {
    item: Item;
    selected: boolean;
    stringFrom: boolean;
    fileBase: string;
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
  {:else if item.kind === "photo"}
    <img
      src="{fileBase}/{item.fileId}"
      alt={item.text || item.fileName || "Photo"}
      draggable={false}
      style:height="{item.h - 56}px"
    />
    <div class="caption">{item.text}</div>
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
