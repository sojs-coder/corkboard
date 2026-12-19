import { boardAccess } from "@/lib/access";

export async function GET(req: Request) {
  const access = await boardAccess(req, "read");
  if (access.denied) return access.denied;
  const board = await access.store.getBoard();
  return Response.json(board, { headers: { "Cache-Control": "no-store" } });
}
