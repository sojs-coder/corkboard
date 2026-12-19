import type { Board, FileMeta, Item, Link } from "../types";
import type { PhotoSize } from "../photoSizes";

/**
 * Where the board lives. Swap implementations with BOARD_BACKEND.
 * Every method is called only after the request has been authenticated.
 */
export interface BoardStore {
  getBoard(): Promise<Board>;
  /** True once the starter board has been written (so it's never re-seeded). */
  isSeeded(): Promise<boolean>;
  markSeeded(): Promise<void>;
  putItem(item: Item): Promise<void>;
  patchItem(id: string, patch: Partial<Item>): Promise<Item | null>;
  /** Deletes the item, its strings, and its file if it has one. */
  deleteItem(id: string): Promise<void>;
  putLink(link: Link): Promise<void>;
  deleteLink(id: string): Promise<void>;
  saveFile(meta: FileMeta, data: Uint8Array): Promise<void>;
  getFile(id: string, photoSize?: PhotoSize): Promise<{ meta: FileMeta; data: Uint8Array } | null>;
  savePhoto(id: string, size: PhotoSize, data: Uint8Array): Promise<void>;
}
