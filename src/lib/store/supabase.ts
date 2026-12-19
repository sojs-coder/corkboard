import { createClient, SupabaseClient } from "@supabase/supabase-js";
import type { Board, FileMeta, Item, Link } from "../types";
import { photoKey, PHOTO_SIZES, type PhotoSize } from "../photoSizes";
import type { BoardStore } from "./types";

const BUCKET = "board-files";

/**
 * Keeps the board in Supabase Postgres (tables from supabase/schema.sql)
 * and uploads in a private Storage bucket. Uses the service role key on the
 * server only; the browser never talks to Supabase directly.
 */
export class SupabaseStore implements BoardStore {
  private db: SupabaseClient;

  constructor(url: string, serviceKey: string) {
    this.db = createClient(url, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }

  private check<T>(res: { data: T; error: { message: string } | null }): T {
    if (res.error) throw new Error(`Supabase: ${res.error.message}`);
    return res.data;
  }

  async getBoard(): Promise<Board> {
    const [items, links] = await Promise.all([
      this.db.from("board_items").select("data"),
      this.db.from("board_links").select("id, from_id, to_id, color"),
    ]);
    return {
      items: (this.check(items) ?? []).map((r: { data: Item }) => r.data),
      links: (this.check(links) ?? []).map(
        (r: { id: string; from_id: string; to_id: string; color: Link["color"] }) => ({
          id: r.id,
          from: r.from_id,
          to: r.to_id,
          color: r.color,
        }),
      ),
    };
  }

  async isSeeded() {
    const rows = this.check(
      await this.db.from("board_meta").select("value").eq("key", "seeded").maybeSingle(),
    );
    return !!rows;
  }

  async markSeeded() {
    this.check(await this.db.from("board_meta").upsert({ key: "seeded", value: "true" }));
  }

  async putItem(item: Item) {
    this.check(await this.db.from("board_items").upsert({ id: item.id, data: item }));
  }

  async patchItem(id: string, patch: Partial<Item>) {
    const row = this.check(
      await this.db.from("board_items").select("data").eq("id", id).maybeSingle(),
    ) as { data: Item } | null;
    if (!row) return null;
    const next = { ...row.data, ...patch, id, kind: row.data.kind, updatedAt: new Date().toISOString() };
    this.check(await this.db.from("board_items").update({ data: next }).eq("id", id));
    return next;
  }

  async deleteItem(id: string) {
    const row = this.check(
      await this.db.from("board_items").select("data").eq("id", id).maybeSingle(),
    ) as { data: Item } | null;
    if (!row) return;
    this.check(await this.db.from("board_links").delete().or(`from_id.eq.${id},to_id.eq.${id}`));
    this.check(await this.db.from("board_items").delete().eq("id", id));
    const fileId = row.data.fileId;
    if (fileId) {
      this.check(await this.db.from("board_files").delete().eq("id", fileId));
      await this.db.storage.from(BUCKET).remove([fileId, ...PHOTO_SIZES.map((size) => photoKey(fileId, size))]);
    }
  }

  async putLink(link: Link) {
    this.check(
      await this.db
        .from("board_links")
        .upsert({ id: link.id, from_id: link.from, to_id: link.to, color: link.color }),
    );
  }

  async deleteLink(id: string) {
    this.check(await this.db.from("board_links").delete().eq("id", id));
  }

  async saveFile(meta: FileMeta, data: Uint8Array) {
    const up = await this.db.storage
      .from(BUCKET)
      .upload(meta.id, data, { contentType: meta.mime, upsert: false });
    if (up.error) throw new Error(`Supabase storage: ${up.error.message}`);
    this.check(
      await this.db.from("board_files").insert({
        id: meta.id,
        name: meta.name,
        mime: meta.mime,
        size: meta.size,
        created_at: meta.createdAt,
      }),
    );
  }

  async savePhoto(id: string, size: PhotoSize, data: Uint8Array) {
    const key = photoKey(id, size);
    const bucket = this.db.storage.from(BUCKET);
    this.check(await bucket.upload(key, data, { contentType: "image/webp", upsert: true }));
    const parent = this.check(await this.db.from("board_files").select("id").eq("id", id).maybeSingle());
    if (!parent) this.check(await bucket.remove([key]));
  }

  async getFile(id: string, photoSize?: PhotoSize) {
    const row = this.check(
      await this.db.from("board_files").select("*").eq("id", id).maybeSingle(),
    ) as { id: string; name: string; mime: string; size: number; created_at: string } | null;
    if (!row) return null;
    const dl = await this.db.storage.from(BUCKET).download(photoSize ? photoKey(id, photoSize) : id);
    if (dl.error || !dl.data) return null;
    return {
      meta: { id: row.id, name: row.name, mime: photoSize ? "image/webp" : row.mime, size: photoSize ? dl.data.size : row.size, createdAt: row.created_at },
      data: new Uint8Array(await dl.data.arrayBuffer()),
    };
  }
}
