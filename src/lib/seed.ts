import { promises as fs } from "fs";
import type { Item, Link } from "./types";
import { cleanNewItem, cleanNewLink } from "./validate";

/**
 * An optional starter board, loaded once into an empty board.
 * It comes from outside the code so nothing personal lives in the repo:
 *   SEED_JSON  the board as JSON text ({ "items": [...], "links": [...] })
 *   SEED_FILE  a path to a file holding the same
 * With neither set, the board starts empty.
 */
export async function starterBoard(): Promise<{ items: Item[]; links: Link[] }> {
  let raw = process.env.SEED_JSON;
  if (!raw && process.env.SEED_FILE) raw = await fs.readFile(process.env.SEED_FILE, "utf8");
  if (!raw) return { items: [], links: [] };
  const parsed = JSON.parse(raw) as { items?: unknown[]; links?: unknown[] };
  const items = (parsed.items ?? []).map(cleanNewItem).filter((i): i is Item => !!i);
  const ids = new Set(items.map((i) => i.id));
  const links = (parsed.links ?? [])
    .map(cleanNewLink)
    .filter((l): l is Link => !!l && ids.has(l.from) && ids.has(l.to));
  return { items, links };
}
