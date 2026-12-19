import type { RequestHandler } from "./$types";
import { accountAccess } from "#lib/access";
import { GoogleError } from "#lib/google/auth";
import { attachment, isGid } from "#lib/google/gmail";

/**
 * ?account=&msg=&att=&name= : one attachment, always as a download (never
 * rendered inline, so an HTML or SVG attachment can't run on this origin).
 */
export const GET: RequestHandler = async ({ request: req, url }) => {
  const access = await accountAccess(req, "read");
  if ("denied" in access) return access.denied;
  const gid = url.searchParams.get("account"), msg = url.searchParams.get("msg"), att = url.searchParams.get("att");
  if (!isGid(gid) || !isGid(msg) || !att || !/^[A-Za-z0-9_-]{1,2000}$/.test(att)) return Response.json({ error: "Bad request." }, { status: 400 });
  const name = (url.searchParams.get("name") ?? "attachment").replace(/[\r\n"\\/]/g, "_").slice(0, 200) || "attachment";
  try {
    const bytes = await attachment(access.account.id, gid, msg, att);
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
