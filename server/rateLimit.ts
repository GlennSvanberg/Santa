type Bucket = { count: number; resetAt: number };

export class LoginRateLimiter {
  private readonly buckets = new Map<string, Bucket>();

  constructor(
    private readonly limit = 8,
    private readonly windowMs = 10 * 60 * 1000,
  ) {}

  check(key: string, now = Date.now()): { ok: boolean; retryAfterSec: number } {
    const current = this.buckets.get(key);
    if (!current || current.resetAt <= now) {
      this.buckets.set(key, { count: 1, resetAt: now + this.windowMs });
      return { ok: true, retryAfterSec: 0 };
    }
    if (current.count >= this.limit) {
      return { ok: false, retryAfterSec: Math.max(1, Math.ceil((current.resetAt - now) / 1000)) };
    }
    current.count += 1;
    return { ok: true, retryAfterSec: 0 };
  }
}

export function clientIp(headers: Record<string, string | string[] | undefined>, fallback: string): string {
  const forwarded = headers["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.trim()) {
    return forwarded.split(",")[0]!.trim();
  }
  if (Array.isArray(forwarded) && forwarded[0]) {
    return forwarded[0].split(",")[0]!.trim();
  }
  return fallback || "unknown";
}
