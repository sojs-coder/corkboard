import { cookies } from "next/headers";
import { authMode, checkPassword, makeSession, sameOrigin, sessionCookie } from "@/lib/auth";

let lastFail = 0;

export async function POST(req: Request) {
  if (!sameOrigin(req)) return Response.json({ error: "Bad origin" }, { status: 403 });
  if (authMode() !== "password") {
    return Response.json({ error: "No password is set on this server" }, { status: 400 });
  }
  const body = (await req.json().catch(() => null)) as { password?: unknown } | null;
  const attempt = typeof body?.password === "string" ? body.password : "";
  // Slow down guessing: at most one failed try per second.
  const wait = lastFail + 1000 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  if (!checkPassword(attempt)) {
    lastFail = Date.now();
    return Response.json({ error: "Wrong password" }, { status: 401 });
  }
  const jar = await cookies();
  jar.set(sessionCookie.name, makeSession(), sessionCookie.options);
  return Response.json({ ok: true });
}
