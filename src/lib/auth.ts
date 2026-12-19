import { createHash, createHmac, timingSafeEqual } from "crypto";
import { getRequestEvent } from "$app/server";

export const SESSION_COOKIE = "cb_session";
const MAX_AGE = 60 * 60 * 24 * 30; // 30 days

function password(): string | undefined {
  const p = process.env.AUTH_PASSWORD;
  return p && p.length > 0 ? p : undefined;
}

function secret(): string {
  const s = process.env.AUTH_SECRET;
  if (s && s.length >= 16) return s;
  // Falls back to a key derived from the password, so changing the
  // password also signs everyone out.
  return createHash("sha256").update(`corkboard:${password() ?? ""}`).digest("hex");
}

/**
 * With no AUTH_PASSWORD the board is open, but only in development
 * (`npm run dev`). A production server refuses to run open.
 */
export function authMode(): "open" | "password" | "misconfigured" {
  if (password()) return "password";
  return process.env.NODE_ENV === "production" ? "misconfigured" : "open";
}

function sign(value: string) {
  return createHmac("sha256", secret()).update(value).digest("base64url");
}

export function makeSession(): string {
  const exp = String(Math.floor(Date.now() / 1000) + MAX_AGE);
  return `${exp}.${sign(exp)}`;
}

function validSession(token: string | undefined): boolean {
  if (!token) return false;
  const [exp, mac] = token.split(".");
  if (!exp || !mac || !/^\d+$/.test(exp)) return false;
  if (Number(exp) < Date.now() / 1000) return false;
  const want = Buffer.from(sign(exp));
  const got = Buffer.from(mac);
  return want.length === got.length && timingSafeEqual(want, got);
}

export function checkPassword(attempt: string): boolean {
  const p = password();
  if (!p) return false;
  const a = createHash("sha256").update(attempt).digest();
  const b = createHash("sha256").update(p).digest();
  return timingSafeEqual(a, b);
}

export async function isSignedIn(): Promise<boolean> {
  const { cookies } = getRequestEvent();
  const mode = authMode();
  if (mode === "open") return true;
  if (mode === "misconfigured") return false;
  return validSession(cookies.get(SESSION_COOKIE));
}

export const sessionCookie = {
  name: SESSION_COOKIE,
  options: {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.COOKIE_SECURE
      ? process.env.COOKIE_SECURE !== "false"
      : process.env.NODE_ENV === "production",
    path: "/",
    maxAge: MAX_AGE,
  },
};

function apiKey(): string | undefined {
  const k = process.env.API_KEY;
  return k && k.length > 0 ? k : password();
}

let lastBadKey = 0;

/**
 * Scripts can call the API with `Authorization: Bearer <API_KEY>` instead of
 * a browser session. API_KEY falls back to AUTH_PASSWORD when it isn't set.
 * Returns null when the request carries no bearer token at all.
 */
async function bearerOk(req: Request): Promise<boolean | null> {
  const header = req.headers.get("authorization");
  if (!header || !/^Bearer\s+/i.test(header)) return null;
  const key = apiKey();
  const given = header.replace(/^Bearer\s+/i, "").trim();
  if (key) {
    const a = createHash("sha256").update(given).digest();
    const b = createHash("sha256").update(key).digest();
    if (timingSafeEqual(a, b)) return true;
  }
  // Slow down guessing: at most one failed key per second.
  const wait = lastBadKey + 1000 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastBadKey = Date.now();
  return false;
}

const unauthorized = () => Response.json({ error: "Not signed in" }, { status: 401 });

/** For reads: a 401 response unless signed in or holding the API key, else null. */
export async function denyUnlessSignedIn(req: Request): Promise<Response | null> {
  const bearer = await bearerOk(req);
  if (bearer !== null) return bearer ? null : unauthorized();
  return (await isSignedIn()) ? null : unauthorized();
}

/**
 * Writes must come from this site's own pages. Browsers send Origin on
 * POST/PATCH/DELETE, so a page on another site can't change the board.
 */
export function sameOrigin(req: Request): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return true; // non-browser clients (curl) carry no cookie anyway
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

/** Auth and origin check for a write. Returns a response to send back, or null to go on. */
export async function guardWrite(req: Request): Promise<Response | null> {
  const bearer = await bearerOk(req);
  if (bearer !== null) return bearer ? null : unauthorized();
  if (!sameOrigin(req)) return Response.json({ error: "Bad origin" }, { status: 403 });
  return (await isSignedIn()) ? null : unauthorized();
}
