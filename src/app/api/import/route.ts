import { guardWrite } from "@/lib/auth";
import { getStore } from "@/lib/store";
import { Item, Link } from "@/lib/types";
import { cleanNewItem, cleanNewLink } from "@/lib/validate";

/**
 * Adds items and strings from a board export ({ items, links }).
 * Anything whose id is already on the board is left alone. Photos and
 * files are skipped, because an export carries no file contents.
 */
export async function POST(req: Request) {
  const denied = await guardWrite(req);
  if (denied) return denied;
  const body = (await req.json().catch(() => null)) as { items?: unknown[]; links?: unknown[] } | null;
  if (!body || !Array.isArray(body.items)) {
    return Response.json({ error: "Expected { items, links }" }, { status: 400 });
  }
  const store = await getStore();
  const current = await store.getBoard();
  const have = new Set(current.items.map((i) => i.id));
  const items = body.items
    .map(cleanNewItem)
    .filter((i): i is Item => !!i && i.kind !== "photo" && i.kind !== "file" && !have.has(i.id));
  for (const item of items) await store.putItem(item);
  const ids = new Set([...have, ...items.map((i) => i.id)]);
  const haveLinks = new Set(current.links.map((l) => l.id));
  const links = (Array.isArray(body.links) ? body.links : [])
    .map(cleanNewLink)
    .filter((l): l is Link => !!l && !haveLinks.has(l.id) && ids.has(l.from) && ids.has(l.to));
  for (const link of links) await store.putLink(link);
  return Response.json({ added: { items: items.length, links: links.length } });
}
