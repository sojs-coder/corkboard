<script lang="ts">
  import { onMount } from "svelte";
  import { NOTE_COLORS, type Item, type NoteColor } from "#lib/types";

  const LABEL: Record<Item["kind"], string> = {
    note: "Note",
    card: "Card (first line is the title)",
    photo: "Caption",
    file: "Label",
    todo: "To-do list (first line is the title, then one task per line; [x] marks one done)",
    link: "Link (the web address, and a title if you like)",
    contact: "Contact",
  };

  let {
    item,
    onSave,
    onCancel,
  }: {
    item: Item;
    onSave: (patch: Partial<Item>) => void;
    onCancel: () => void;
  } = $props();

  // Seeded once from the item, like the React useState initialisers.
  // svelte-ignore state_referenced_locally
  let text = $state(item.text);
  // svelte-ignore state_referenced_locally
  let color = $state<NoteColor>(item.color);
  let ref: HTMLTextAreaElement | undefined = $state();

  onMount(() => {
    const el = ref;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  });

  const save = () => onSave(item.kind === "note" ? { text, color } : { text });

  function onkeydown(e: KeyboardEvent) {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) save();
    if (e.key === "Escape") onCancel();
  }
</script>

<div class="dialog-backdrop" role="presentation" onpointerdown={(e) => e.target === e.currentTarget && onCancel()}>
  <div class="dialog {item.kind === 'note' ? `paper-${color}` : 'paper-white'}" role="dialog" aria-label={LABEL[item.kind]}>
    <label class="dialog-label" for="edit-text">
      {LABEL[item.kind]}
    </label>
    <textarea
      id="edit-text"
      bind:this={ref}
      bind:value={text}
      {onkeydown}
      rows={item.kind === "photo" || item.kind === "file" ? 2 : 6}
      maxlength={5000}
      placeholder={item.kind === "card" ? "Title\nAnything else" : "Write something"}
    ></textarea>
    {#if item.kind === "note"}
      <div class="swatches" role="radiogroup" aria-label="Paper color">
        {#each NOTE_COLORS as c (c)}
          <button
            type="button"
            role="radio"
            aria-checked={c === color}
            aria-label={c}
            class="swatch paper-{c}{c === color ? ' on' : ''}"
            onclick={() => (color = c)}
          ></button>
        {/each}
      </div>
    {/if}
    <p class="dialog-tip">Wrap words in **double stars** to make them bold.</p>
    <div class="dialog-buttons">
      <button type="button" onclick={onCancel}>Cancel</button>
      <button type="button" class="primary" onclick={save}>Save</button>
    </div>
  </div>
</div>
