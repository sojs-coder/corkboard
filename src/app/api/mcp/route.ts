import { createMcpHandler } from "@modelcontextprotocol/server";
import { gate } from "@/lib/mcp/auth";
import { createBoardServer } from "@/lib/mcp/server";

/**
 * Model Context Protocol endpoint (Streamable HTTP, stateless).
 * Every request is checked by `gate` (Origin, then MCP_API_KEY) before the
 * SDK reads its body, and is served by a fresh server instance, so nothing
 * carries over between requests or callers.
 */

const MAX_BODY = 256 * 1024;

const g = globalThis as unknown as { __mcpHandler?: ReturnType<typeof createMcpHandler> };

function handler() {
  g.__mcpHandler ??= createMcpHandler(() => createBoardServer(), {
    // 2025-era clients (initialize handshake) are served statelessly too.
    legacy: "stateless",
    maxRequestBodySize: MAX_BODY,
    // The tool list never changes, so there is nothing to subscribe to.
    maxSubscriptions: 4,
    // Error messages can quote request content, so only the kind is logged.
    onerror: (err) => console.warn(`MCP request rejected: ${err.name}`),
    logger: { warn: () => console.warn("MCP SDK warning"), debug: () => {} },
  });
  return g.__mcpHandler;
}

async function serve(req: Request): Promise<Response> {
  const denied = await gate(req);
  if (denied) return denied;
  const declared = Number(req.headers.get("content-length") ?? 0);
  if (declared > MAX_BODY) return new Response("Request too large", { status: 413 });
  const res = await handler().fetch(req);
  const headers = new Headers(res.headers);
  headers.set("Cache-Control", "no-store");
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

export const POST = serve;
export const GET = serve;
export const DELETE = serve;
export const OPTIONS = serve;
