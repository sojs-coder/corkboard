<script lang="ts">
  import { tokenize } from "./text";

  /** Renders **bold** spans and line breaks. Nothing else is interpreted. */
  let { text }: { text: string } = $props();

  const lines = $derived(tokenize(text));
</script>

{#each lines as line, i}{#each line as tok}{#if tok.kind === "bold"}<strong>{tok.text}</strong>{:else if tok.kind === "link"}<span class="link">{tok.text}</span>{:else}{tok.text}{/if}{/each}{#if i < lines.length - 1}<br />{/if}{/each}
