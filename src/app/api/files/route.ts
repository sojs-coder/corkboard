import { randomUUID } from "crypto";
import { guardWrite } from "@/lib/auth";
import { getStore } from "@/lib/store";

const MAX_BYTES = Number(process.env.MAX_UPLOAD_MB ?? 25) * 1024 * 1024;

export async function POST(req: Request) {
  const denied = await guardWrite(req);
  if (denied) return denied;
  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  if (!file || typeof file === "string") {
    return Response.json({ error: "No file" }, { status: 400 });
  }
  if (file.size > MAX_BYTES) {
    return Response.json({ error: "File too large" }, { status: 413 });
  }
  const meta = {
    id: randomUUID(),
    name: (file.name || "file").slice(0, 300),
    mime: (file.type || "application/octet-stream").slice(0, 200),
    size: file.size,
    createdAt: new Date().toISOString(),
  };
  await (await getStore()).saveFile(meta, new Uint8Array(await file.arrayBuffer()));
  return Response.json(meta, { status: 201 });
}
