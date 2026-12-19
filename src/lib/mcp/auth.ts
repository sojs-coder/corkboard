import { createHash, timingSafeEqual } from "crypto";

/**
 * Access to /api/mcp. It has its own key, MCP_API_KEY, and nothing else
 * opens it: no browser session, no AUTH_PASSWORD, no API_KEY. Without a
 * usable key the endpoint answers 404 to everything, in development too.
 */

export const MIN_KEY_LENGTH = 32;

const digest = (s: string) => createHash("sha256").update(s).digest();

export type KeyState = { ok: true; key: string } | { ok: false; reason: "unset" | "short" | "reused" };

export function mcpKey(): KeyState {
  const key = process.env.MCP_API_KEY ?? "";
  if (!key) return { ok: false, reason: "unset" };
  if (key.length < MIN_KEY_LENGTH) return { ok: false, reason: "short" };
  // Refuse a key that would also open the board some other way.
  for (const other of [process.env.AUTH_PASSWORD, process.env.API_KEY]) {
    if (other && timingSafeEqual(digest(other), digest(key))) return { ok: false, reason: "reused" };
  }
  return { ok: true, key };
}

/** Exact origins (scheme://host[:port]) allowed to call from a browser. None by default. */
function allowedOrigins(): Set<string> {
  return new Set(
    (process.env.MCP_ALLOWED_ORIGINS ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  );
}

let lastBadKey = 0;
let warned = false;

const json = (status: number, error: string, extra?: HeadersInit) =>
  Response.json(
    { jsonrpc: "2.0", id: null, error: { code: -32001, message: error } },
    { status, headers: { "Cache-Control": "no-store", ...extra } },
  );

/**
 * Checks a request before the MCP SDK sees it. Returns a response to send
 * back, or null to go on. Order: enabled, Origin, then the bearer key.
 */
export async function gate(req: Request): Promise<Response | null> {
  const state = mcpKey();
  if (!state.ok) {
    if (!warned && state.reason !== "unset") {
      warned = true;
      // Says why, never the key.
      console.warn(
        state.reason === "short"
          ? `MCP is off: MCP_API_KEY must be at least ${MIN_KEY_LENGTH} characters.`
          : "MCP is off: MCP_API_KEY must differ from AUTH_PASSWORD and API_KEY.",
      );
    }
    return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
  }

  // DNS rebinding and cross-site pages: a browser always sends Origin.
  const origin = req.headers.get("origin");
  if (origin !== null && !allowedOrigins().has(origin)) return json(403, "Origin not allowed");

  const header = req.headers.get("authorization") ?? "";
  const m = /^Bearer[ ]+([^\s]+)[ ]*$/i.exec(header);
  if (m && timingSafeEqual(digest(m[1]), digest(state.key))) return null;

  if (header) {
    // Slow down guessing: at most one failed key per second.
    const wait = lastBadKey + 1000 - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastBadKey = Date.now();
  }
  return json(401, "Missing or wrong MCP key", { "WWW-Authenticate": 'Bearer realm="corkboard-mcp"' });
}
