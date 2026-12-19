import { redirect } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";
import { currentAccount } from "#lib/access";
import { finishConnect, STATE_COOKIE } from "#lib/google/auth";

export const GET: RequestHandler = async ({ url, cookies }) => {
  const account = await currentAccount();
  if (!account) redirect(303, "/login");
  const state = cookies.get(STATE_COOKIE);
  cookies.delete(STATE_COOKIE, { path: "/api/google" });
  const code = url.searchParams.get("code");
  if (!state || state !== url.searchParams.get("state") || !code) redirect(303, "/account?google=failed");
  try {
    const email = await finishConnect(account.id, code, `${url.origin}/api/google/callback`);
    redirect(303, `/account?google=${encodeURIComponent(email)}`);
  } catch (err) {
    if ((err as { status?: number })?.status === 303) throw err;
    console.error("google connect:", (err as Error).message);
    redirect(303, "/account?google=failed");
  }
};
