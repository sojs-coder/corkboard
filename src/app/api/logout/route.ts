import { cookies } from "next/headers";
import { sameOrigin, sessionCookie } from "@/lib/auth";

export async function POST(req: Request) {
  if (!sameOrigin(req)) return Response.json({ error: "Bad origin" }, { status: 403 });
  const jar = await cookies();
  jar.delete(sessionCookie.name);
  return Response.json({ ok: true });
}
