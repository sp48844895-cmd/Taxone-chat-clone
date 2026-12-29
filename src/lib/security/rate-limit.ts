/**
 * A small in-memory rate limiter: at most `limit` hits per key in any
 * `windowMs`. It lives in this process, which is right for one app server;
 * with several servers each would count separately and the limits would
 * need to move to Redis.
 */

type Bucket = { hits: number[] };

const store = new Map<string, Bucket>();
let lastSweep = 0;

export type RateResult = { allowed: true } | { allowed: false; retryAfterSeconds: number };

export function rateLimit(key: string, limit: number, windowMs: number, now = Date.now()): RateResult {
  if (now - lastSweep > 60_000) {
    lastSweep = now;
    for (const [name, bucket] of store) {
      if (bucket.hits.length === 0 || now - bucket.hits[bucket.hits.length - 1]! > 60 * 60_000) store.delete(name);
    }
  }
  const bucket = store.get(key) ?? { hits: [] };
  bucket.hits = bucket.hits.filter((time) => now - time < windowMs);
  if (bucket.hits.length >= limit) {
    store.set(key, bucket);
    return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((windowMs - (now - bucket.hits[0]!)) / 1000)) };
  }
  bucket.hits.push(now);
  store.set(key, bucket);
  return { allowed: true };
}

/** Forgets a key, used after a successful sign-in so earlier mistakes do not count against the next one. */
export function clearRateLimit(key: string): void {
  store.delete(key);
}

/**
 * The caller's address as the reverse proxy reports it. The app listens on
 * the loopback interface behind that proxy, so these headers come from it
 * and not from the caller.
 */
export function clientAddress(headers: Headers): string {
  const real = headers.get("x-real-ip")?.trim();
  if (real) return real;
  const forwarded = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || "unknown";
}

/**
 * Whether a state-changing request came from this site. Browsers send Origin
 * on every cross-site POST, so a request whose Origin names another host was
 * started by another website. A request with no Origin is a script or server
 * call, which carries no browser cookies by accident.
 */
export function sameOrigin(origin: string | null, host: string | null): boolean {
  if (!origin || origin === "null") return origin !== "null";
  if (!host) return false;
  try {
    return new URL(origin).host.toLowerCase() === host.toLowerCase();
  } catch {
    return false;
  }
}
