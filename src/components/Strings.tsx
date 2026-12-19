import { Item, Link } from "@/lib/types";

const STROKE: Record<string, string> = {
  red: "#c0262d",
  blue: "#1f5fae",
  black: "#222",
  green: "#2e7d32",
};

/** Where an item's pin goes, in board coordinates. */
export function pinPoint(it: Item) {
  return { x: it.x + it.w / 2, y: it.y + 13 };
}

/** A string sags under its own weight: more for longer runs. */
function sagPath(a: { x: number; y: number }, b: { x: number; y: number }) {
  const mx = (a.x + b.x) / 2;
  const my = (a.y + b.y) / 2;
  const sag = Math.min(90, Math.hypot(b.x - a.x, b.y - a.y) * 0.08);
  return `M${a.x},${a.y} Q${mx},${my + sag * 2} ${b.x},${b.y}`;
}

export default function Strings({
  items,
  links,
  selectedLink,
}: {
  items: Record<string, Item>;
  links: Link[];
  selectedLink: string | null;
}) {
  return (
    <svg className="layer-strings" width="1" height="1" aria-hidden>
      {links.map((l) => {
        const a = items[l.from];
        const b = items[l.to];
        if (!a || !b) return null;
        const d = sagPath(pinPoint(a), pinPoint(b));
        const on = l.id === selectedLink;
        return (
          <g key={l.id}>
            <path d={d} className="string-shadow" />
            <path
              d={d}
              className={`string${on ? " string-on" : ""}`}
              style={{ stroke: STROKE[l.color] ?? STROKE.red }}
            />
            <path d={d} className="string-hit" data-link-id={l.id} />
          </g>
        );
      })}
    </svg>
  );
}
