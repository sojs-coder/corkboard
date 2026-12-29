import type { RequestHandler } from "./$types";
import { accountAccess } from "#lib/access";
import { GoogleError } from "#lib/google/auth";
import sharp from "sharp";
import { attachment, inlineImagePart, isGid } from "#lib/google/gmail";

/**
 * Downloads stay opaque. Preview responses contain decoded, re-encoded raster images only.
 */
export const GET: RequestHandler = async ({ request: req, url }) => {
  const access = await accountAccess(req, "read");
  if ("denied" in access) return access.denied;
  const gid = url.searchParams.get("account"), msg = url.searchParams.get("msg"), att = url.searchParams.get("att");
  const inline = url.searchParams.has("part"), preview = url.searchParams.has("preview");
  if (!isGid(gid) || !isGid(msg) || !att || !(inline ? /^[0-9.]{1,80}$/ : /^[A-Za-z0-9_-]{1,2000}$/).test(att)) return Response.json({ error: "Bad request." }, { status: 400 });
  const name = (url.searchParams.get("name") ?? "attachment").replace(/[\r\n"\\/]/g, "_").slice(0, 200) || "attachment";
  try {
    const bytes = inline ? await inlineImagePart(access.account.id, gid, msg, att) : await attachment(access.account.id, gid, msg, att);
    if (!bytes) return new Response(null, { status: 404 });
    if (preview) {
      if (bytes.length > 12 * 1024 * 1024) return new Response(null, { status: 413 });
      try {
        const image = sharp(bytes, { limitInputPixels: 30_000_000 });
        const { format } = await image.metadata();
        if (!format || !["jpeg", "png", "gif", "webp", "heif"].includes(format)) return new Response(null, { status: 415 });
        const result = await image.rotate().resize(1000, 1000, { fit: "inside", withoutEnlargement: true }).webp().toBuffer();
        return new Response(new Uint8Array(result), { headers: {
          "Content-Type": "image/webp", "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store",
          "Content-Security-Policy": "sandbox; default-src 'none'",
        } });
      } catch { return new Response(null, { status: 415 }); }
    }
    return new Response(new Uint8Array(bytes), {
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Disposition": `attachment; filename="${name.replace(/[^\x20-\x7e]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(name)}`,
        "Cache-Control": "private, no-store",
      },
    });
  } catch (e) {
    if (e instanceof GoogleError) return Response.json({ error: e.message }, { status: e.status === 404 ? 404 : 502 });
    throw e;
  }
};
