import type { Pool } from "pg";
import type { Board, FileMeta, Item, Link } from "../types";
import type { BoardStore } from "./types";

/**
 * One account's board in accounts mode. The account id is fixed when the
 * store is made, from a verified session or token, and every statement
 * filters on it; ids that collide with another account's never meet,
 * because account_id is part of every primary and foreign key.
 */
export class AccountStore implements BoardStore {
  constructor(
    private readonly pool: Pool,
    readonly accountId: string,
  ) {
    if (!accountId) throw new Error("AccountStore needs an account id");
  }

  private async q<T>(text: string, values: unknown[] = []) {
    return (await this.pool.query(text, [this.accountId, ...values])).rows as T[];
  }

  async getBoard(): Promise<Board> {
    const [items, links] = await Promise.all([
      this.q<{ data: Item }>("select data from cb_items where account_id = $1"),
      this.q<{ id: string; from_id: string; to_id: string; color: Link["color"] }>(
        "select id, from_id, to_id, color from cb_links where account_id = $1",
      ),
    ]);
    return {
      items: items.map((r) => r.data),
      links: links.map((r) => ({ id: r.id, from: r.from_id, to: r.to_id, color: r.color })),
    };
  }

  async isSeeded() {
    return (await this.q("select 1 from cb_meta where account_id = $1 and key = 'seeded'")).length > 0;
  }

  async markSeeded() {
    await this.q(
      "insert into cb_meta (account_id, key, value) values ($1, 'seeded', 'true') on conflict (account_id, key) do nothing",
    );
  }

  async putItem(item: Item) {
    await this.q(
      `insert into cb_items (account_id, id, data) values ($1, $2, $3)
       on conflict (account_id, id) do update set data = excluded.data, updated_at = now()`,
      [item.id, item],
    );
  }

  async patchItem(id: string, patch: Partial<Item>) {
    const rows = await this.q<{ data: Item }>(
      `update cb_items set data = data || $3::jsonb, updated_at = now()
       where account_id = $1 and id = $2 returning data`,
      [id, JSON.stringify({ ...patch, updatedAt: new Date().toISOString() })],
    );
    return rows[0]?.data ?? null;
  }

  async deleteItem(id: string) {
    const client = await this.pool.connect();
    try {
      await client.query("begin");
      const res = await client.query<{ data: Item }>(
        "delete from cb_items where account_id = $1 and id = $2 returning data",
        [this.accountId, id],
      );
      const fileId = res.rows[0]?.data.fileId;
      if (fileId) await client.query("delete from cb_files where account_id = $1 and id = $2", [this.accountId, fileId]);
      await client.query("commit");
    } catch (err) {
      await client.query("rollback");
      throw err;
    } finally {
      client.release();
    }
  }

  async putLink(link: Link) {
    // The composite foreign keys refuse ends that aren't this account's items.
    await this.q(
      `insert into cb_links (account_id, id, from_id, to_id, color) values ($1, $2, $3, $4, $5)
       on conflict (account_id, id) do update set from_id = excluded.from_id, to_id = excluded.to_id, color = excluded.color`,
      [link.id, link.from, link.to, link.color],
    );
  }

  async deleteLink(id: string) {
    await this.q("delete from cb_links where account_id = $1 and id = $2", [id]);
  }

  async saveFile(meta: FileMeta, data: Uint8Array) {
    await this.q(
      "insert into cb_files (account_id, id, name, mime, size, data, created_at) values ($1, $2, $3, $4, $5, $6, $7)",
      [meta.id, meta.name, meta.mime, meta.size, Buffer.from(data), meta.createdAt],
    );
  }

  async getFile(id: string) {
    const rows = await this.q<{ id: string; name: string; mime: string; size: string; data: Buffer; created_at: Date }>(
      "select id, name, mime, size, data, created_at from cb_files where account_id = $1 and id = $2",
      [id],
    );
    const r = rows[0];
    if (!r) return null;
    return {
      meta: { id: r.id, name: r.name, mime: r.mime, size: Number(r.size), createdAt: new Date(r.created_at).toISOString() },
      data: new Uint8Array(r.data),
    };
  }
}
