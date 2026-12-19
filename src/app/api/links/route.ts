import { guardWrite } from "@/lib/auth";
import { getStore } from "@/lib/store";
import { cleanNewLink } from "@/lib/validate";

export async function POST(req: Request) {
  const denied = await guardWrite(req);
  if (denied) return denied;
  const link = cleanNewLink(await req.json().catch(() => null));
  if (!link) return Response.json({ error: "Invalid string" }, { status: 400 });
  try {
    await (await getStore()).putLink(link);
  } catch {
    return Response.json({ error: "Both ends must exist" }, { status: 400 });
  }
  return Response.json(link, { status: 201 });
}
