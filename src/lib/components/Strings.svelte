<script lang="ts">
  import type { Item, Link } from "#lib/types";
  import { pinPoint, sagPath } from "./geometry";

  const STROKE: Record<string, string> = {
    red: "#c0262d",
    blue: "#1f5fae",
    black: "#222",
    green: "#2e7d32",
  };

  let {
    items,
    links,
    selectedLink,
    draft,
  }: {
    items: Record<string, Item>;
    links: Link[];
    selectedLink: string | null;
    draft: { from: string; end: { x: number; y: number } } | null;
  } = $props();
</script>

<svg class="layer-strings" width="1" height="1" aria-hidden="true">
  {#each links as l (l.id)}
    {@const a = items[l.from]}
    {@const b = items[l.to]}
    {#if a && b}
      {@const d = sagPath(pinPoint(a), pinPoint(b))}
      <g>
        <path {d} class="string-shadow" />
        <path {d} class="string{l.id === selectedLink ? ' string-on' : ''}" style:stroke={STROKE[l.color] ?? STROKE.red} />
        <path {d} class="string-hit" data-link-id={l.id} />
      </g>
    {/if}
  {/each}
  {#if draft && items[draft.from]}
    <path d={sagPath(pinPoint(items[draft.from]), draft.end)} class="string string-draft" style:stroke={STROKE.red} />
  {/if}
</svg>
