import type { RequestHandler } from "./$types";
import { createMcpHandler, type McpRequestContext } from "@modelcontextprotocol/server";
import { gate } from "#lib/mcp/auth";
import { createBoardServer } from "#lib/mcp/server";
import type { BoardStore } from "#lib/store/types";

/**
 * Model Context Protocol endpoint (Streamable HTTP, stateless).
 * Every request is checked by `gate` (Origin, then the credential) before
 * the SDK reads its body, and is served by a fresh server instance bound to
 * the one board that credential opens, so nothing carries over between
 * requests or callers.
 */

const MAX_BODY = 256 * 1024;

const g = globalThis as unknown as { __mcpHandler?: ReturnType<typeof createMcpHandler> };

// The store travels only from `gate` to this factory, inside the authInfo
// this route passes to the SDK (the SDK never fills authInfo itself). A
// request without one gets no server at all.
const STORE = "corkboardStore";
function serverFor(ctx: McpRequestContext) {
  const store = ctx.authInfo?.extra?.[STORE] as BoardStore | undefined;
  if (!store || typeof store.getBoard !== "function") throw new Error("MCP request has no board");
  return createBoardServer(store);
}

function handler() {
  g.__mcpHandler ??= createMcpHandler(serverFor, {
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
  const access = await gate(req).catch(() => {
    console.error("MCP auth failed: storage error");
    return { denied: Response.json({ error: "Unavailable" }, { status: 503, headers: { "Cache-Control": "no-store" } }) };
  });
  if ("denied" in access) return access.denied;
  const declared = Number(req.headers.get("content-length") ?? 0);
  if (declared > MAX_BODY) return new Response("Request too large", { status: 413 });
  const res = await handler().fetch(req, {
    authInfo: { token: "[redacted]", clientId: access.clientId, scopes: [], extra: { [STORE]: access.store } },
  });
  const headers = new Headers(res.headers);
  headers.set("Cache-Control", "no-store");
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

const handle: RequestHandler = ({ request }) => serve(request);

export const POST = handle;
export const GET = handle;
export const DELETE = handle;
export const OPTIONS = handle;
