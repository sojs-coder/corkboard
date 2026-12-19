import { guardWrite } from "@/lib/auth";
import { getStore } from "@/lib/store";
import { cleanNewItem } from "@/lib/validate";

export async function POST(req: Request) {
  const denied = await guardWrite(req);
  if (denied) return denied;
  const item = cleanNewItem(await req.json().catch(() => null));
  if (!item) return Response.json({ error: "Invalid item" }, { status: 400 });
  await (await getStore()).putItem(item);
  return Response.json(item, { status: 201 });
}
