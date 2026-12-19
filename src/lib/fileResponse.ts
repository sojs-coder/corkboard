import type { FileMeta } from "./types";

// Shown in the browser; everything else downloads. SVG is left out on
// purpose because it can carry scripts.
const INLINE = /^(image\/(png|jpeg|gif|webp|avif|heic|heif)|application\/pdf|text\/plain|video\/(mp4|quicktime|webm)|audio\/(mpeg|mp4|wav|webm))$/;

/** An upload as an HTTP response, sandboxed, with the given Cache-Control. */
export function fileResponse(file: { meta: FileMeta; data: Uint8Array }, cacheControl: string): Response {
  const inline = INLINE.test(file.meta.mime);
  const name = encodeURIComponent(file.meta.name);
  return new Response(Buffer.from(file.data), {
    headers: {
      "Content-Type": inline ? file.meta.mime : "application/octet-stream",
      "Content-Length": String(file.data.byteLength),
      "Content-Disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${name}`,
      "Content-Security-Policy": "sandbox; default-src 'none'; img-src 'self'; media-src 'self'",
      "Cache-Control": cacheControl,
    },
  });
}
