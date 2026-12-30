import type { Pool } from "pg";
import type { Board, FileMeta, Item, Link } from "../types";
import { photoKey, PHOTO_SIZES, type PhotoSize } from "../photoSizes";
import type { BoardStore } from "./types";
import { bucket } from "./bucket";

const key = (boardId: string, id: string) => `${boardId}/${id}`;

/**
 * One board in accounts mode. The board id is fixed when the store is made,
 * only after the caller's membership has been checked server-side (see
 * boardStoreFor in access.ts), and every statement filters on it; ids that
 * collide with another board's never meet, because board_id is part of
 * every primary and foreign key.
 */
export class BoardDbStore implements BoardStore {
  constructor(
    private readonly pool: Pool,
    readonly boardId: string,
  ) {
    if (!boardId) throw new Error("BoardDbStore needs a board id");
  }

  private async q<T>(text: string, values: unknown[] = []) {
    return (await this.pool.query(text, [this.boardId, ...values])).rows as T[];
  }

  async getBoard(): Promise<Board> {
    const [items, links] = await Promise.all([
      this.q<{ data: Item }>("select data from cb_items where board_id = $1"),
      this.q<{ id: string; from_id: string; to_id: string; color: Link["color"] }>(
        "select id, from_id, to_id, color from cb_links where board_id = $1",
      ),
    ]);
    return {
      items: items.map((r) => r.data),
      links: links.map((r) => ({ id: r.id, from: r.from_id, to: r.to_id, color: r.color })),
    };
  }

  async isSeeded() {
    return (await this.q("select 1 from cb_meta where board_id = $1 and key = 'seeded'")).length > 0;
  }

  async markSeeded() {
    await this.q(
      "insert into cb_meta (board_id, key, value) values ($1, 'seeded', 'true') on conflict (board_id, key) do nothing",
    );
  }

  async putItem(item: Item) {
    await this.q(
      `insert into cb_items (board_id, id, data) values ($1, $2, $3)
       on conflict (board_id, id) do update set data = excluded.data, updated_at = now()`,
      [item.id, item],
    );
  }

  async patchItem(id: string, patch: Partial<Item>) {
    // Column values (f) merge key by key, so two people editing different cells don't clobber each other; null clears one.
    const { f, ...rest } = patch;
    const rows = await this.q<{ data: Item }>(
      `update cb_items set data = data || $3::jsonb
         || case when $4::jsonb is null then '{}'::jsonb else jsonb_build_object('f', jsonb_strip_nulls(coalesce(data->'f', '{}') || $4::jsonb)) end,
         updated_at = now()
       where board_id = $1 and id = $2 returning data`,
      [id, JSON.stringify({ ...rest, updatedAt: new Date().toISOString() }), f ? JSON.stringify(f) : null],
    );
    return rows[0]?.data ?? null;
  }

  async deleteItem(id: string) {
    const client = await this.pool.connect();
    try {
      await client.query("begin");
      const res = await client.query<{ data: Item }>(
        "delete from cb_items where board_id = $1 and id = $2 returning data",
        [this.boardId, id],
      );
      const fileId = res.rows[0]?.data.fileId;
      if (fileId) {
        await client.query("delete from cb_files where board_id = $1 and id = $2", [this.boardId, fileId]);
        await client.query("delete from cb_files where board_id = $1 and id = any($2)", [this.boardId, PHOTO_SIZES.map((size) => photoKey(fileId, size))]);
      }
      await client.query("commit");
      const b = bucket();
      if (fileId && b) {
        const keys = [fileId, ...PHOTO_SIZES.map((size) => photoKey(fileId, size))].map((id) => key(this.boardId, id));
        // The rows are gone either way; a leftover object only costs space.
        b.remove(keys).catch((err) => console.error("bucket cleanup:", err));
      }
    } catch (err) {
      await client.query("rollback");
      throw err;
    } finally {
      client.release();
    }
  }

  /** An upload and its photo sizes, for a caller that already removed the item. */
  async deleteFile(fileId: string) {
    const ids = [fileId, ...PHOTO_SIZES.map((size) => photoKey(fileId, size))];
    await this.pool.query("delete from cb_files where board_id = $1 and id = any($2)", [this.boardId, ids]);
    await bucket()?.remove(ids.map((id) => key(this.boardId, id))).catch((err) => console.error("bucket cleanup:", err));
  }

  async putLink(link: Link) {
    // The composite foreign keys refuse ends that aren't this board's items.
    await this.q(
      `insert into cb_links (board_id, id, from_id, to_id, color) values ($1, $2, $3, $4, $5)
       on conflict (board_id, id) do update set from_id = excluded.from_id, to_id = excluded.to_id, color = excluded.color`,
      [link.id, link.from, link.to, link.color],
    );
  }

  async deleteLink(id: string) {
    await this.q("delete from cb_links where board_id = $1 and id = $2", [id]);
  }

  async saveFile(meta: FileMeta, data: Uint8Array) {
    const b = bucket();
    if (b) await b.put(key(this.boardId, meta.id), data, meta.mime);
    await this.q(
      "insert into cb_files (board_id, id, name, mime, size, data, created_at) values ($1, $2, $3, $4, $5, $6, $7)",
      [meta.id, meta.name, meta.mime, meta.size, b ? null : Buffer.from(data), meta.createdAt],
    );
  }

  async savePhoto(id: string, size: PhotoSize, data: Uint8Array) {
    const b = bucket();
    if (b) await b.put(key(this.boardId, photoKey(id, size)), data, "image/webp");
    const rows = await this.q<{ id: string }>(
      `insert into cb_files (board_id, id, name, mime, size, data, created_at)
       select board_id, $3, name, 'image/webp', $4, $5, created_at
       from cb_files where board_id = $1 and id = $2 for key share
       on conflict (board_id, id) do nothing
       returning id`,
      [id, photoKey(id, size), data.byteLength, b ? null : Buffer.from(data)],
    );
    // The photo was deleted meanwhile: drop the copy we just stored.
    if (b && rows.length === 0) await b.remove([key(this.boardId, photoKey(id, size))]).catch(() => {});
  }

  async getFile(id: string, photoSize?: PhotoSize) {
    const rows = await this.q<{ id: string; name: string; mime: string; size: string; data: Buffer | null; created_at: Date }>(
      "select id, name, mime, size, data, created_at from cb_files where board_id = $1 and id = $2",
      [photoSize ? photoKey(id, photoSize) : id],
    );
    const r = rows[0];
    if (!r) return null;
    // Rows from before the bucket still hold their bytes.
    const data = r.data ? new Uint8Array(r.data) : await bucket()?.get(key(this.boardId, r.id));
    if (!data) return null;
    return {
      meta: { id: r.id, name: r.name, mime: r.mime, size: Number(r.size), createdAt: new Date(r.created_at).toISOString() },
      data,
    };
  }
}
