import { createHash, timingSafeEqual } from "crypto";
import { accountsConfig } from "../accounts/config";
import { accountsReady } from "../accounts/db";
import { defaultBoard, listBoards } from "../accounts/boards";
import { tokenAccount } from "../accounts/service";
import { boardStoreFor } from "../access";
import { getStore } from "../store";
import type { BoardScope } from "./server";

/**
 * Access to /api/mcp.
 *
 * Accounts mode off: it has its own key, MCP_API_KEY, and nothing else
 * opens it: no browser session, no AUTH_PASSWORD, no API_KEY. Without a
 * usable key the endpoint answers 404 to everything, in development too.
 *
 * Accounts mode on: only a per-account credential (cbm_…) opens it, looked
 * up by its hash; it opens that account's default board (the oldest board
 * it owns, else the first it joined) and nothing else. Other boards the
 * account can reach are not available over MCP.
 * MCP_API_KEY, API_KEY, AUTH_PASSWORD and browser sessions never do.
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

async function slowDown() {
  // Slow down guessing: at most one failed key per second.
  const wait = lastBadKey + 1000 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastBadKey = Date.now();
}

const bearer = (req: Request) => /^Bearer[ ]+([^\s]+)[ ]*$/i.exec(req.headers.get("authorization") ?? "")?.[1];
const challenge = () => ({ "WWW-Authenticate": 'Bearer realm="corkboard-mcp"' });

export type Gate = { denied: Response } | { scope: BoardScope; clientId: string };

/** The one shared board (accounts mode off). Its only id is "shared". */
const SHARED_ID = "shared";
const sharedScope: BoardScope = {
  open: async (board) => (board === undefined || board === SHARED_ID ? getStore() : null),
  list: async () => [{ id: SHARED_ID, name: "Board", role: "owner", members: 1, default: true }],
};

/** Every board the credential's account belongs to; membership is checked on each open. */
function accountScope(accountId: string): BoardScope {
  return {
    accountId,
    open: async (board) => (await boardStoreFor(accountId, board ?? null))?.store ?? null,
    list: async () => {
      const [boards, def] = await Promise.all([listBoards(accountId), defaultBoard(accountId)]);
      return boards.map((b) => ({ id: b.id, name: b.name, role: b.role, members: b.members, default: b.id === def }));
    },
  };
}

/**
 * Checks a request before the MCP SDK sees it, and picks the boards the
 * request may reach. Order: enabled, Origin, then the credential.
 */
export async function gate(req: Request): Promise<Gate> {
  const cfg = accountsConfig();
  if (cfg.mode !== "off") return accountGate(req, cfg.mode === "on");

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
    return { denied: new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } }) };
  }

  // DNS rebinding and cross-site pages: a browser always sends Origin.
  const origin = req.headers.get("origin");
  if (origin !== null && !allowedOrigins().has(origin)) return { denied: json(403, "Origin not allowed") };

  const given = bearer(req);
  if (given && timingSafeEqual(digest(given), digest(state.key))) return { scope: sharedScope, clientId: "mcp-api-key" };

  if (req.headers.has("authorization")) await slowDown();
  return { denied: json(401, "Missing or wrong MCP key", challenge()) };
}

async function accountGate(req: Request, configured: boolean): Promise<Gate> {
  if (!configured || !(await accountsReady())) return { denied: json(503, "Accounts aren't ready on this server yet") };
  const origin = req.headers.get("origin");
  if (origin !== null && !allowedOrigins().has(origin)) return { denied: json(403, "Origin not allowed") };
  const given = bearer(req);
  const found = given ? await tokenAccount(given) : null;
  if (found) return { scope: accountScope(found.accountId), clientId: found.tokenId };
  if (req.headers.has("authorization")) await slowDown();
  return { denied: json(401, "Missing, wrong or revoked MCP credential", challenge()) };
}
