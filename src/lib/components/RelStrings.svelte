<script lang="ts">
  import type { Item } from "#lib/types";
  import type { Column } from "#lib/sheets";
  import { REL_COLORS } from "./cells/meta";

  // "Linked rows" columns, drawn as dashed coloured strings between pins.
  let { items, columns }: { items: Record<string, Item>; columns: Column[] } = $props();

  const rels = $derived(columns.filter((c) => c.type === "relation"));
  const lines = $derived(
    rels.flatMap((c, k) =>
      Object.values(items).flatMap((a) => {
        const v = a.f?.[c.id];
        if (!Array.isArray(v)) return [];
        return v.flatMap((id) => {
          const b = items[id];
          if (!b || b.id === a.id) return [];
          const A = { x: a.x + a.w / 2, y: a.y + 34 };
          const B = { x: b.x + b.w / 2, y: b.y + 34 };
          const mx = (A.x + B.x) / 2;
          const my = (A.y + B.y) / 2 + Math.min(60, Math.hypot(B.x - A.x, B.y - A.y) * 0.08);
          return [{ key: `${c.id}:${a.id}:${id}`, d: `M${A.x},${A.y} Q${mx},${my + 20} ${B.x},${B.y}`, k: k % REL_COLORS.length, name: c.name, mx, my: my + 8 }];
        });
      }),
    ),
  );
</script>

{#if lines.length}
  <svg class="layer-strings" width="1" height="1" aria-hidden="true">
    <defs>
      {#each REL_COLORS as color, k (k)}
        <marker id="rel-arr{k}" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
          <path d="M0,0L10,5L0,10z" fill={color} />
        </marker>
      {/each}
    </defs>
    {#each lines as l (l.key)}
      <path d={l.d} stroke={REL_COLORS[l.k]} stroke-width="2.5" stroke-dasharray="7 5" fill="none" marker-end="url(#rel-arr{l.k})" />
      <text x={l.mx} y={l.my} fill={REL_COLORS[l.k]} font-family="DM Mono, monospace" font-size="12" text-anchor="middle"
        style="paint-order:stroke;stroke:#b27d4a;stroke-width:4px">{l.name}</text>
    {/each}
  </svg>
{/if}
