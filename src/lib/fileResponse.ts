import type { FileMeta } from "./types";

// Shown in the browser; everything else downloads. SVG is left out on
// purpose because it can carry scripts.
const INLINE = /^(image\/(png|jpeg|gif|webp|avif|heic|heif)|application\/pdf|text\/plain|video\/(mp4|quicktime|webm)|audio\/(mpeg|mp4|wav|webm))$/;

const PREVIEW_TYPES: Record<string, string> = {
  pdf: "application/pdf",
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif",
  webp: "image/webp", avif: "image/avif", bmp: "image/bmp", ico: "image/x-icon", svg: "image/svg+xml",
  mp3: "audio/mpeg", m4a: "audio/mp4", aac: "audio/aac", wav: "audio/wav", flac: "audio/flac", oga: "audio/ogg",
  mp4: "video/mp4", m4v: "video/mp4", webm: "video/webm", mov: "video/quicktime", ogv: "video/ogg",
  ogg: "audio/ogg",
};
const TEXT_EXT = /\.(txt|md|markdown|mdx|csv|tsv|log|json|jsonl|xml|yaml|yml|toml|ini|conf|html?|css|m?js|tsx?|jsx|py|rb|sh|sql)$/i;

function previewType({ meta, data }: { meta: FileMeta; data: Uint8Array }) {
  const mime = meta.mime.toLowerCase().split(";", 1)[0].trim();
  const extension = meta.name.toLowerCase().split(".").pop() ?? "";
  const type = Object.hasOwn(PREVIEW_TYPES, extension) ? PREVIEW_TYPES[extension] : mime;
  const sample = data.subarray(0, 4096);

  if (type === "application/pdf" && Buffer.from(sample.subarray(0, 5)).toString() === "%PDF-") return type;
  if (/^(audio|video)\/[\w.+-]+$/.test(mime)) return mime;
  if (/^(audio|video)\/[\w.+-]+$/.test(type)) return type;
  if (mime === "application/ogg") return "audio/ogg";
  if (/^image\/(png|jpeg|gif|webp|avif|heic|heif|bmp|tiff|x-icon|vnd\.microsoft\.icon|svg\+xml)$/.test(type)) return type;
  if (mime.startsWith("text/") || /^application\/(json|xml|javascript|[\w.+-]+\+(json|xml))$/.test(mime) || TEXT_EXT.test(meta.name)) {
    return "text/plain";
  }

  if ((sample[0] === 0xff && sample[1] === 0xfe) || (sample[0] === 0xfe && sample[1] === 0xff)) return "text/plain";
  try {
    const decoded = new TextDecoder("utf-8", { fatal: true }).decode(sample, { stream: sample.length < data.length });
    if (!/[\u0000-\u0008\u000e-\u001f]/.test(decoded)) return "text/plain";
  } catch {
    // Binary files with no previewable type can still be downloaded.
  }
  return null;
}

/** An upload as an HTTP response, sandboxed, with the given Cache-Control. */
export function fileResponse(file: { meta: FileMeta; data: Uint8Array }, cacheControl: string, query: URLSearchParams): Response {
  const download = query.has("download");
  const preview = query.has("preview") && !download;
  const type = preview ? previewType(file) : file.meta.mime;
  if (!type && preview) return new Response(null, { status: 415, headers: { "Cache-Control": "no-store" } });
  const inline = !download && (preview || INLINE.test(file.meta.mime));
  const name = encodeURIComponent(file.meta.name.toWellFormed()).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16)}`);
  return new Response(Buffer.from(file.data), {
    headers: {
      "Content-Type": inline && type ? type : "application/octet-stream",
      "Content-Length": String(file.data.byteLength),
      "Content-Disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${name}`,
      "Content-Security-Policy": "sandbox; default-src 'none'; img-src 'self'; media-src 'self'",
      "Cache-Control": cacheControl,
    },
  });
}
