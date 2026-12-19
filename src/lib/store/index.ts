import { accountsConfig } from "../accounts/config";
import { starterBoard } from "../seed";
import { LocalStore } from "./local";
import { PostgresStore } from "./postgres";
import { SupabaseStore } from "./supabase";
import type { BoardStore } from "./types";

// Next bundles each route separately, so a plain module variable would give
// every route its own store (and its own write queue). Keep one per process.
const g = globalThis as unknown as {
  __boardStore?: BoardStore;
  __boardSeeding?: Promise<void> | null;
};

function create(): BoardStore {
  const backend = (
    process.env.BOARD_BACKEND ?? (process.env.DATABASE_URL ? "postgres" : "local")
  ).toLowerCase();
  if (backend === "postgres") {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("BOARD_BACKEND=postgres needs DATABASE_URL");
    return new PostgresStore(url);
  }
  if (backend === "supabase") {
    const url = process.env.SUPABASE_URL;
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !key) {
      throw new Error("BOARD_BACKEND=supabase needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY");
    }
    return new SupabaseStore(url, key);
  }
  if (backend !== "local") throw new Error(`Unknown BOARD_BACKEND "${backend}"`);
  return new LocalStore(process.env.DATA_DIR ?? "./data");
}

/** The shared board store (accounts mode off), with the starter board written on first use. */
export async function getStore(): Promise<BoardStore> {
  // The single shared board never serves in accounts mode, even by mistake.
  if (accountsConfig().mode !== "off") throw new Error("the shared board is disabled in accounts mode");
  if (!g.__boardStore) g.__boardStore = create();
  const s = g.__boardStore;
  if (!g.__boardSeeding) {
    g.__boardSeeding = (async () => {
      if (await s.isSeeded()) return;
      const { items, links } = await starterBoard();
      for (const item of items) await s.putItem(item);
      for (const link of links) await s.putLink(link);
      await s.markSeeded();
    })().catch((err) => {
      g.__boardSeeding = null;
      throw err;
    });
  }
  await g.__boardSeeding;
  return s;
}
