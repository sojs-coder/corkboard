import { denyUnlessSignedIn } from "@/lib/auth";
import { getStore } from "@/lib/store";

export async function GET(req: Request) {
  const denied = await denyUnlessSignedIn(req);
  if (denied) return denied;
  const board = await (await getStore()).getBoard();
  return Response.json(board, { headers: { "Cache-Control": "no-store" } });
}
