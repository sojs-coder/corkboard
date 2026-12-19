import { redirect } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";
import { currentAccount } from "#lib/access";
import { authUrl, googleConfigured, newState, STATE_COOKIE } from "#lib/google/auth";

/** Starts connecting a Google account (a plain link from the Account page). */
export const GET: RequestHandler = async ({ url, cookies }) => {
  const account = await currentAccount();
  if (!account) redirect(303, "/login");
  if (!googleConfigured()) return new Response("Google isn't set up on this server (GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, SECRETS_KEY).", { status: 503 });
  const state = newState();
  cookies.set(STATE_COOKIE, state, { path: "/api/google", httpOnly: true, sameSite: "lax", secure: url.protocol === "https:", maxAge: 600 });
  // Google is another origin: SvelteKit's redirect() refuses external URLs, so send the 303 ourselves.
  return new Response(null, { status: 303, headers: { Location: authUrl(`${url.origin}/api/google/callback`, state, url.searchParams.get("hint") ?? undefined) } });
};
