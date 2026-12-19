import { promises as fs } from "fs";
import path from "path";
import type { Board, FileMeta, Item, Link } from "../types";
import { isId } from "../validate";
import { photoKey, PHOTO_SIZES, type PhotoSize } from "../photoSizes";
import type { BoardStore } from "./types";

interface Doc {
  seeded: boolean;
  items: Record<string, Item>;
  links: Record<string, Link>;
  files: Record<string, FileMeta>;
}

/**
 * Keeps the board in one JSON file plus a folder of uploads.
 * Needs no accounts, so it's the default for running on your own machine
 * or a single server with a disk.
 */
export class LocalStore implements BoardStore {
  private dir: string;
  private file: string;
  private filesDir: string;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(dir: string) {
    this.dir = path.resolve(dir);
    this.file = path.join(this.dir, "board.json");
    this.filesDir = path.join(this.dir, "files");
  }

  /** Runs reads and writes one at a time so two saves never interleave. */
  private run<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(fn, fn);
    this.queue = next.catch(() => undefined);
    return next;
  }

  /** Reads the file fresh each time, so it never serves a stale copy. */
  private async load(): Promise<Doc> {
    try {
      const raw = await fs.readFile(this.file, "utf8");
      const parsed = JSON.parse(raw) as Partial<Doc>;
      return {
        seeded: !!parsed.seeded,
        items: parsed.items ?? {},
        links: parsed.links ?? {},
        files: parsed.files ?? {},
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
      return { seeded: false, items: {}, links: {}, files: {} };
    }
  }

  private async save(doc: Doc) {
    await fs.mkdir(this.dir, { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(doc, null, 1));
    await fs.rename(tmp, this.file);
  }

  getBoard(): Promise<Board> {
    return this.run(async () => {
      const d = await this.load();
      return { items: Object.values(d.items), links: Object.values(d.links) };
    });
  }

  isSeeded() {
    return this.run(async () => (await this.load()).seeded);
  }

  markSeeded() {
    return this.run(async () => {
      const d = await this.load();
      d.seeded = true;
      await this.save(d);
    });
  }

  putItem(item: Item) {
    return this.run(async () => {
      const d = await this.load();
      d.items[item.id] = item;
      await this.save(d);
    });
  }

  patchItem(id: string, patch: Partial<Item>) {
    return this.run(async () => {
      const d = await this.load();
      const cur = d.items[id];
      if (!cur) return null;
      const next = { ...cur, ...patch, id, kind: cur.kind, updatedAt: new Date().toISOString() };
      d.items[id] = next;
      await this.save(d);
      return next;
    });
  }

  deleteItem(id: string) {
    return this.run(async () => {
      const d = await this.load();
      const item = d.items[id];
      if (!item) return;
      delete d.items[id];
      for (const l of Object.values(d.links)) {
        if (l.from === id || l.to === id) delete d.links[l.id];
      }
      if (item.fileId && isId(item.fileId)) {
        delete d.files[item.fileId];
        await fs.rm(path.join(this.filesDir, item.fileId), { force: true });
        for (const size of PHOTO_SIZES) {
          await fs.rm(path.join(this.filesDir, photoKey(item.fileId, size)), { force: true });
        }
      }
      await this.save(d);
    });
  }

  putLink(link: Link) {
    return this.run(async () => {
      const d = await this.load();
      if (!d.items[link.from] || !d.items[link.to]) throw new Error("Both ends must exist");
      d.links[link.id] = link;
      await this.save(d);
    });
  }

  deleteLink(id: string) {
    return this.run(async () => {
      const d = await this.load();
      delete d.links[id];
      await this.save(d);
    });
  }

  saveFile(meta: FileMeta, data: Uint8Array) {
    return this.run(async () => {
      if (!isId(meta.id)) throw new Error("Bad file id");
      await fs.mkdir(this.filesDir, { recursive: true });
      await fs.writeFile(path.join(this.filesDir, meta.id), data);
      const d = await this.load();
      d.files[meta.id] = meta;
      await this.save(d);
    });
  }

  savePhoto(id: string, size: PhotoSize, data: Uint8Array) {
    return this.run(async () => {
      if (!isId(id) || !(await this.load()).files[id]) return;
      await fs.writeFile(path.join(this.filesDir, photoKey(id, size)), data);
    });
  }

  getFile(id: string, photoSize?: PhotoSize) {
    return this.run(async () => {
      if (!isId(id)) return null;
      const d = await this.load();
      const meta = d.files[id];
      if (!meta) return null;
      try {
        const data = await fs.readFile(path.join(this.filesDir, photoSize ? photoKey(id, photoSize) : id));
        return { meta: photoSize ? { ...meta, mime: "image/webp", size: data.byteLength } : meta, data: new Uint8Array(data) };
      } catch {
        return null;
      }
    });
  }
}
