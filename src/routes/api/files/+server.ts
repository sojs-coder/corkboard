import type { RequestHandler } from "./$types";
import { randomUUID } from "crypto";
import { boardAccess } from "#lib/access";

const MAX_BYTES = Number(process.env.MAX_UPLOAD_MB ?? 25) * 1024 * 1024;

export const POST: RequestHandler = async ({ request: req }) => {
  const access = await boardAccess(req, "write");
  if (access.denied) return access.denied;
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
  await access.store.saveFile(meta, new Uint8Array(await file.arrayBuffer()));
  return Response.json(meta, { status: 201 });
};
