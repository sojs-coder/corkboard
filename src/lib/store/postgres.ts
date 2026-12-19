import { Pool } from "pg";
import type { Board, FileMeta, Item, Link } from "../types";
import { photoKey, PHOTO_SIZES, type PhotoSize } from "../photoSizes";
import type { BoardStore } from "./types";

const SCHEMA = `
create table if not exists board_items (
  id text primary key,
  data jsonb not null,
  updated_at timestamptz not null default now()
);
create table if not exists board_links (
  id text primary key,
  from_id text not null references board_items(id) on delete cascade,
  to_id text not null references board_items(id) on delete cascade,
  color text not null default 'red'
);
create table if not exists board_files (
  id text primary key,
  name text not null,
  mime text not null,
  size bigint not null,
  data bytea not null,
  created_at timestamptz not null default now()
);
create table if not exists board_meta (
  key text primary key,
  value text not null
);
`;

/**
 * Keeps everything in Postgres: the board as rows and uploads as bytea.
 * One database to back up, nothing on the app's disk. Tables are created
 * on first use.
 */
export class PostgresStore implements BoardStore {
  private pool: Pool;
  private ready: Promise<void>;

  constructor(connectionString: string) {
    const ssl = process.env.PGSSL === "true" ? { rejectUnauthorized: false } : undefined;
    this.pool = new Pool({ connectionString, ssl, max: 5 });
    this.ready = this.pool.query(SCHEMA).then(() => undefined);
  }

  private async q<T = Record<string, unknown>>(text: string, values: unknown[] = []) {
    await this.ready;
    return (await this.pool.query(text, values)).rows as T[];
  }

  async getBoard(): Promise<Board> {
    const [items, links] = await Promise.all([
      this.q<{ data: Item }>("select data from board_items"),
      this.q<{ id: string; from_id: string; to_id: string; color: Link["color"] }>(
        "select id, from_id, to_id, color from board_links",
      ),
    ]);
    return {
      items: items.map((r) => r.data),
      links: links.map((r) => ({ id: r.id, from: r.from_id, to: r.to_id, color: r.color })),
    };
  }

  async isSeeded() {
    const rows = await this.q("select 1 from board_meta where key = 'seeded'");
    return rows.length > 0;
  }

  async markSeeded() {
    await this.q(
      "insert into board_meta (key, value) values ('seeded', 'true') on conflict (key) do nothing",
    );
  }

  async putItem(item: Item) {
    await this.q(
      `insert into board_items (id, data) values ($1, $2)
       on conflict (id) do update set data = excluded.data, updated_at = now()`,
      [item.id, item],
    );
  }

  async patchItem(id: string, patch: Partial<Item>) {
    // cleanPatch never carries id or kind, so they can't change here.
    const rows = await this.q<{ data: Item }>(
      `update board_items set data = data || $2::jsonb, updated_at = now()
       where id = $1 returning data`,
      [id, JSON.stringify({ ...patch, updatedAt: new Date().toISOString() })],
    );
    return rows[0]?.data ?? null;
  }

  async deleteItem(id: string) {
    await this.ready;
    const client = await this.pool.connect();
    try {
      await client.query("begin");
      const res = await client.query<{ data: Item }>(
        "delete from board_items where id = $1 returning data",
        [id],
      );
      const fileId = res.rows[0]?.data.fileId;
      if (fileId) {
        await client.query("delete from board_files where id = $1", [fileId]);
        await client.query("delete from board_files where id = any($1)", [PHOTO_SIZES.map((size) => photoKey(fileId, size))]);
      }
      await client.query("commit");
    } catch (err) {
      await client.query("rollback");
      throw err;
    } finally {
      client.release();
    }
  }

  async putLink(link: Link) {
    await this.q(
      `insert into board_links (id, from_id, to_id, color) values ($1, $2, $3, $4)
       on conflict (id) do update set from_id = excluded.from_id, to_id = excluded.to_id, color = excluded.color`,
      [link.id, link.from, link.to, link.color],
    );
  }

  async deleteLink(id: string) {
    await this.q("delete from board_links where id = $1", [id]);
  }

  async saveFile(meta: FileMeta, data: Uint8Array) {
    await this.q(
      "insert into board_files (id, name, mime, size, data, created_at) values ($1, $2, $3, $4, $5, $6)",
      [meta.id, meta.name, meta.mime, meta.size, Buffer.from(data), meta.createdAt],
    );
  }

  async savePhoto(id: string, size: PhotoSize, data: Uint8Array) {
    await this.q(
      `insert into board_files (id, name, mime, size, data, created_at)
       select $2, name, 'image/webp', $3, $4, created_at
       from board_files where id = $1 for key share
       on conflict (id) do nothing`,
      [id, photoKey(id, size), data.byteLength, Buffer.from(data)],
    );
  }

  async getFile(id: string, photoSize?: PhotoSize) {
    const rows = await this.q<{
      id: string;
      name: string;
      mime: string;
      size: string;
      data: Buffer;
      created_at: Date;
    }>("select * from board_files where id = $1", [photoSize ? photoKey(id, photoSize) : id]);
    const r = rows[0];
    if (!r) return null;
    return {
      meta: {
        id: r.id,
        name: r.name,
        mime: r.mime,
        size: Number(r.size),
        createdAt: new Date(r.created_at).toISOString(),
      },
      data: new Uint8Array(r.data),
    };
  }
}
