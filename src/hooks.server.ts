import type { Handle } from "@sveltejs/kit/hooks";

// Sent on every response; replaces the headers() block of the old next.config.ts.
const SECURITY_HEADERS: Record<string, string> = {
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "same-origin",
};

export const handle: Handle = async ({ event, resolve }) => {
  let response = await resolve(event);
  try {
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) response.headers.set(k, v);
  } catch {
    // A Response from fetch() has immutable headers: copy it, then set them.
    response = new Response(response.body, response);
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) response.headers.set(k, v);
  }
  return response;
};
