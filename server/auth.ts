import crypto from "node:crypto";

const COOKIE_NAME = "santa_admin";
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

export type AuthConfig = {
  adminPassword: string | null;
  sessionSecret: string;
  isProduction: boolean;
  setupError: string | null;
};

export function loadAuthConfig(): AuthConfig {
  const isProduction = process.env.NODE_ENV === "production";
  const adminPassword = process.env.ADMIN_PASSWORD?.trim() || null;
  let sessionSecret = process.env.SESSION_SECRET?.trim() || "";
  let setupError: string | null = null;

  if (!adminPassword) {
    if (isProduction) {
      setupError =
        "ADMIN_PASSWORD is missing. Set the environment variable before the admin panel can be used.";
    } else {
      console.warn(
        "[santa-radar] ADMIN_PASSWORD is missing. Set it in .env (see .env.example). Admin login is disabled.",
      );
    }
  }

  if (!sessionSecret) {
    if (isProduction) {
      setupError =
        setupError ??
        "SESSION_SECRET is missing. Set a long random string before the admin panel can be used.";
      sessionSecret = crypto.randomBytes(32).toString("hex");
    } else {
      sessionSecret = crypto.randomBytes(32).toString("hex");
      console.warn(
        "[santa-radar] SESSION_SECRET is missing. Using a temporary key for local development.",
      );
    }
  }

  return { adminPassword, sessionSecret, isProduction, setupError };
}

export function passwordsMatch(provided: string, expected: string): boolean {
  const a = crypto.createHash("sha256").update(provided, "utf8").digest();
  const b = crypto.createHash("sha256").update(expected, "utf8").digest();
  return crypto.timingSafeEqual(a, b);
}

function sign(payload: string, secret: string): string {
  return crypto.createHmac("sha256", secret).update(payload).digest("base64url");
}

export function createSessionCookieValue(secret: string, now = Date.now()): string {
  const payload = Buffer.from(JSON.stringify({ exp: now + SESSION_TTL_MS, n: crypto.randomBytes(8).toString("hex") })).toString(
    "base64url",
  );
  return `${payload}.${sign(payload, secret)}`;
}

export function verifySessionCookieValue(value: string | undefined, secret: string, now = Date.now()): boolean {
  if (!value) return false;
  const dot = value.lastIndexOf(".");
  if (dot <= 0) return false;
  const payload = value.slice(0, dot);
  const sig = value.slice(dot + 1);
  const expected = sign(payload, secret);
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  if (!crypto.timingSafeEqual(a, b)) return false;
  try {
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { exp?: number };
    return typeof parsed.exp === "number" && parsed.exp > now;
  } catch {
    return false;
  }
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

export function sessionCookieHeader(value: string, opts: { secure: boolean; maxAgeSec: number }): string {
  const parts = [
    `${COOKIE_NAME}=${encodeURIComponent(value)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${opts.maxAgeSec}`,
  ];
  if (opts.secure) parts.push("Secure");
  return parts.join("; ");
}

export function clearSessionCookieHeader(secure: boolean): string {
  const parts = [`${COOKIE_NAME}=`, "Path=/", "HttpOnly", "SameSite=Lax", "Max-Age=0"];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

export function readSessionCookie(cookieHeader: string | undefined): string | undefined {
  return parseCookies(cookieHeader)[COOKIE_NAME];
}

export { COOKIE_NAME, SESSION_TTL_MS };
