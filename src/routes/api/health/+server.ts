import type { RequestHandler } from "./$types";
// For the host's health check. Says nothing about the board.
export const GET: RequestHandler = async () => {
  return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
};
