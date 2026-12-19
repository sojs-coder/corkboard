import { denyUnlessSignedIn } from "@/lib/auth";
import { getStore } from "@/lib/store";
import { isId } from "@/lib/validate";

// Shown in the browser; everything else downloads. SVG is left out on
// purpose because it can carry scripts.
const INLINE = /^(image\/(png|jpeg|gif|webp|avif|heic|heif)|application\/pdf|text\/plain|video\/(mp4|quicktime|webm)|audio\/(mpeg|mp4|wav|webm))$/;

export async function GET(req: Request, ctx: RouteContext<"/api/files/[id]">) {
  const denied = await denyUnlessSignedIn(req);
  if (denied) return denied;
  const { id } = await ctx.params;
  if (!isId(id)) return Response.json({ error: "Bad id" }, { status: 400 });
  const file = await (await getStore()).getFile(id);
  if (!file) return Response.json({ error: "Not found" }, { status: 404 });
  const inline = INLINE.test(file.meta.mime);
  const name = encodeURIComponent(file.meta.name);
  return new Response(Buffer.from(file.data), {
    headers: {
      "Content-Type": inline ? file.meta.mime : "application/octet-stream",
      "Content-Length": String(file.data.byteLength),
      "Content-Disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${name}`,
      "Content-Security-Policy": "sandbox; default-src 'none'; img-src 'self'; media-src 'self'",
      "Cache-Control": "private, max-age=31536000, immutable",
    },
  });
}
