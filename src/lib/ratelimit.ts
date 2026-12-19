/**
 * Small in-process counters for sign-in, sign-up and credential guessing.
 * Per process: with one app instance (the Railway default) that is the
 * whole picture; with several, each counts on its own.
 */
const g = globalThis as unknown as { __rateBuckets?: Map<string, { n: number; reset: number }> };
const buckets = (g.__rateBuckets ??= new Map());

/** True while `key` has used fewer than `max` hits in the window. Does not count. */
export function allowed(key: string, max: number): boolean {
  const b = buckets.get(key);
  return !b || b.reset <= Date.now() || b.n < max;
}

/** Counts one hit against `key`. */
export function hit(key: string, windowMs: number) {
  const now = Date.now();
  const b = buckets.get(key);
  if (!b || b.reset <= now) buckets.set(key, { n: 1, reset: now + windowMs });
  else b.n++;
  if (buckets.size > 10_000) {
    for (const [k, v] of buckets) if (v.reset <= now) buckets.delete(k);
  }
}

export function clear(key: string) {
  buckets.delete(key);
}

/**
 * The client address for rate keys only: the last X-Forwarded-For entry,
 * the one added by the proxy in front of the app (earlier entries can be
 * sent by the client itself).
 */
export function clientIp(req: Request): string {
  const fwd = req.headers.get("x-forwarded-for");
  return (fwd?.split(",").pop() ?? "").trim().slice(0, 64) || "local";
}

export const tooMany = () =>
  Response.json({ error: "Too many tries. Wait a few minutes and try again." }, { status: 429, headers: { "Retry-After": "900" } });
