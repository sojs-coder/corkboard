import { getRequestEvent } from "$app/server";
import { accountsConfig } from "./accounts/config";
import { accountsReady, pool } from "./accounts/db";
import { type Account, SESSION_DAYS, sessionAccount } from "./accounts/service";
import { denyUnlessSignedIn, guardWrite, SESSION_COOKIE } from "./auth";
import { boardRole, defaultBoard, type Role } from "./accounts/boards";
import { getStore } from "./store";
import { BoardDbStore } from "./store/account";
import type { BoardStore } from "./store/types";
import { isId } from "./validate";

/**
 * The one way board routes reach storage. With accounts mode off this is
 * the old behavior exactly (session cookie or API_KEY, one board). With it
 * on, only a versioned account session opens the caller's own board;
 * bearer keys, the legacy cookie and the password-era API key never do.
 */

/** Versioned cookie for account sessions; the legacy cb_session is never read in accounts mode. */
export const ACCOUNT_COOKIE = "cb_acct";

export const accountCookieOptions = {
  httpOnly: true,
  sameSite: "lax" as const,
  secure: process.env.COOKIE_SECURE ? process.env.COOKIE_SECURE !== "false" : process.env.NODE_ENV === "production",
  path: "/",
  maxAge: SESSION_DAYS * 24 * 60 * 60,
};

const json = (status: number, error: string, headers?: HeadersInit) =>
  Response.json({ error }, { status, headers: { "Cache-Control": "no-store", ...headers } });

/**
 * Sent on account sign-in, sign-up and sign-out: asks the browser to drop
 * this site's HTTP cache, including any download cached from the shared
 * board before the cutover. Best effort: browsers that ignore it keep their
 * cache (see docs/accounts-cutover.md for the manual cleanup).
 */
export const CLEAR_CACHE = { "Clear-Site-Data": '"cache"', "Cache-Control": "no-store" };

export const unavailable = () => json(503, "Accounts aren't ready on this server yet.");
const notSignedIn = () => json(401, "Not signed in");

/**
 * Strict same-site check for accounts mode: a cookie-carrying write must
 * name this site in Origin. A missing Origin is refused too.
 */
export function strictSameOrigin(req: Request): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return false;
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

/** The signed-in account from the versioned cookie, or null. Accounts mode only. */
export async function currentAccount(): Promise<Account | null> {
  return sessionAccount(getRequestEvent().cookies.get(ACCOUNT_COOKIE));
}

/**
 * The board an account may open: the one asked for (null = its default
 * board) if the account is a member of it, with its role there. Null for
 * a malformed id, an unknown board or a board the account isn't on.
 */
export async function boardStoreFor(
  accountId: string,
  boardId: string | null,
): Promise<{ store: BoardStore; boardId: string; role: Role } | null> {
  if (boardId !== null && !isId(boardId)) return null;
  const id = boardId ?? (await defaultBoard(accountId));
  if (!id) return null;
  const role = await boardRole(accountId, id);
  return role ? { store: new BoardDbStore(pool(), id), boardId: id, role } : null;
}

type Access =
  | { store: BoardStore; account?: Account; boardId?: string; role?: "owner" | "editor"; denied?: undefined }
  | { denied: Response };

/**
 * Accounts-mode checks shared by every account route: enabled, ready,
 * no bearer header, same origin for writes, a live session.
 */
export async function accountAccess(req: Request, kind: "read" | "write"): Promise<{ account: Account } | { denied: Response }> {
  const cfg = accountsConfig();
  if (cfg.mode === "off") return { denied: json(404, "Not found") };
  if (cfg.mode === "misconfigured" || !(await accountsReady())) return { denied: unavailable() };
  // Bearer keys (API_KEY, MCP credentials, anything else) never open account routes.
  if (req.headers.has("authorization")) return { denied: notSignedIn() };
  if (kind === "write" && !strictSameOrigin(req)) return { denied: json(403, "Bad origin") };
  const account = await currentAccount();
  return account ? { account } : { denied: notSignedIn() };
}

export async function boardAccess(req: Request, kind: "read" | "write"): Promise<Access> {
  if (accountsConfig().mode === "off") {
    const denied = kind === "read" ? await denyUnlessSignedIn(req) : await guardWrite(req);
    return denied ? { denied } : { store: await getStore() };
  }
  const a = await accountAccess(req, kind);
  if ("denied" in a) return a;
  // ?board=<id> picks the board; without it, the account's default board.
  // A board the account isn't a member of (or that doesn't exist) is simply not found.
  const requested = new URL(req.url).searchParams.get("board");
  const found = await boardStoreFor(a.account.id, requested || null);
  if (!found) return { denied: json(404, "Not found") };
  return { store: found.store, account: a.account, boardId: found.boardId, role: found.role };
}

export { SESSION_COOKIE as LEGACY_COOKIE };
