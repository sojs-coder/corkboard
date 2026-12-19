import sharp from "sharp";
import { fileResponse } from "./fileResponse";
import { PHOTO_SIZES } from "./photoSizes";
import type { BoardStore } from "./store/types";

export async function storedFileResponse(store: BoardStore, id: string, cache: string, query: URLSearchParams) {
  const size = query.has("download") || query.has("preview")
    ? undefined : PHOTO_SIZES.find((size) => String(size) === query.get("photo"));
  if (size) {
    const resized = await store.getFile(id, size);
    if (resized) return fileResponse(resized, cache, query);
  }

  const original = await store.getFile(id);
  if (!original) return Response.json({ error: "Not found" }, { status: 404, headers: { "Cache-Control": "no-store" } });
  if (!size || original.data.byteLength < 16 * 1024) {
    return fileResponse(original, cache, query);
  }

  let data: Buffer;
  try {
    const image = sharp(original.data, { limitInputPixels: 40_000_000 });
    const meta = await image.metadata();
    if (!meta.format || !["jpeg", "png", "webp", "gif", "heif", "tiff"].includes(meta.format) || (meta.pages ?? 1) > 1) {
      return fileResponse(original, cache, query);
    }
    data = await image.autoOrient().resize(size, size, { fit: "inside", withoutEnlargement: true }).webp({ quality: 82 }).toBuffer();
  } catch {
    return fileResponse(original, cache, query);
  }
  if (data.byteLength >= original.data.byteLength) return fileResponse(original, cache, query);

  try {
    await store.savePhoto(id, size, data);
  } catch (error) {
    console.error("Could not save resized photo", error);
    cache = "no-store";
  }
  return fileResponse({ meta: { ...original.meta, mime: "image/webp" }, data }, cache, query);
}
