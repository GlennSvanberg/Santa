import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express, { type Request, type Response, type NextFunction } from "express";
import {
  clearSessionCookieHeader,
  createSessionCookieValue,
  loadAuthConfig,
  passwordsMatch,
  readSessionCookie,
  SESSION_TTL_MS,
  sessionCookieHeader,
  verifySessionCookieValue,
} from "./auth.js";
import { openDb } from "./db.js";
import { clientIp, LoginRateLimiter } from "./rateLimit.js";
import {
  createPushService,
  TEST_PUSH_PAYLOAD,
  validatePushSubscription,
  validateUnsubscribe,
} from "./push.js";
import { normalizeDurationMs, normalizeSantaLocation, normalizeTeaserMode, toLiveState } from "./signal.js";
import { TeaserEngine } from "./teaser.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

function loadDotEnv() {
  const file = path.join(ROOT, ".env");
  if (!fs.existsSync(file)) return;
  for (const raw of fs.readFileSync(file, "utf8").split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (process.env[key] == null) process.env[key] = value;
  }
}

loadDotEnv();

const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = process.env.DATA_DIR || (process.env.NODE_ENV === "production" ? "/data" : path.join(ROOT, "data"));

const auth = loadAuthConfig();
const db = openDb(DATA_DIR);
const push = createPushService(DATA_DIR);
const limiter = new LoginRateLimiter();
const teaser = new TeaserEngine(undefined, Date.now(), Math.random, db.getRow().teaserMode ?? "far");
const sseClients = new Set<Response>();

function isSecureRequest(req: Request): boolean {
  if (req.secure) return true;
  const proto = req.headers["x-forwarded-proto"];
  if (typeof proto === "string") return proto.split(",")[0]!.trim() === "https";
  return false;
}

function liveState(now = Date.now()) {
  const row = db.getRow();
  const snap = row.active ? undefined : teaser.snapshot(now);
  return toLiveState(row, sseClients.size, now, snap);
}

function adminState(now = Date.now()) {
  const row = db.getRow();
  return {
    ...liveState(now),
    updatedAt: row.updatedAt,
    setupError: auth.setupError,
    pushSubscribers: push.countSubscriptions(),
    teaserMode: row.teaserMode ?? "far",
  };
}

function sendSse(res: Response, event: string, data: unknown) {
  res.write(`event: ${event}\n`);
  res.write(`data: ${JSON.stringify(data)}\n\n`);
}

function broadcastState() {
  const payload = liveState();
  for (const client of sseClients) {
    try {
      sendSse(client, "state", payload);
    } catch {
      sseClients.delete(client);
    }
  }
}

function requireAdmin(req: Request, res: Response, next: NextFunction) {
  if (auth.setupError && auth.isProduction) {
    res.status(503).json({ error: auth.setupError });
    return;
  }
  const cookie = readSessionCookie(req.headers.cookie);
  if (!verifySessionCookieValue(cookie, auth.sessionSecret)) {
    res.status(401).json({ error: "Not signed in" });
    return;
  }
  next();
}

const app = express();
app.set("trust proxy", 1);
app.disable("x-powered-by");
app.use(express.json({ limit: "16kb" }));

app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Frame-Options", "DENY");
  if (req.path === "/admin" || req.path.startsWith("/admin/")) {
    res.setHeader("X-Robots-Tag", "noindex, nofollow");
  }
  next();
});

app.get("/api/health", (_req, res) => {
  try {
    db.getRow();
    res.json({ ok: true, service: "santa-radar" });
  } catch {
    res.status(500).json({ ok: false });
  }
});

app.get("/api/state", (_req, res) => {
  res.json(liveState());
});

app.get("/api/stream", (req, res) => {
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders?.();

  sseClients.add(res);
  sendSse(res, "state", liveState());
  broadcastState();

  const heartbeat = setInterval(() => {
    try {
      res.write(`: ping ${Date.now()}\n\n`);
      sendSse(res, "state", liveState());
    } catch {
      clearInterval(heartbeat);
    }
  }, 1000);

  req.on("close", () => {
    clearInterval(heartbeat);
    sseClients.delete(res);
    broadcastState();
  });
});

app.post("/api/admin/login", (req, res) => {
  if (auth.setupError) {
    res.status(503).json({ error: auth.setupError });
    return;
  }
  if (!auth.adminPassword) {
    res.status(503).json({
      error: "ADMIN_PASSWORD is missing. Set the environment variable for local development (see .env.example).",
    });
    return;
  }

  const ip = clientIp(req.headers as Record<string, string | string[] | undefined>, req.ip || "");
  const gate = limiter.check(ip);
  if (!gate.ok) {
    res.setHeader("Retry-After", String(gate.retryAfterSec));
    res.status(429).json({ error: "Too many attempts. Please wait a moment." });
    return;
  }

  const password = typeof req.body?.password === "string" ? req.body.password : "";
  if (!passwordsMatch(password, auth.adminPassword)) {
    res.status(401).json({ error: "Wrong password" });
    return;
  }

  const value = createSessionCookieValue(auth.sessionSecret);
  res.setHeader(
    "Set-Cookie",
    sessionCookieHeader(value, {
      secure: isSecureRequest(req),
      maxAgeSec: Math.floor(SESSION_TTL_MS / 1000),
    }),
  );
  res.json({ ok: true });
});

app.post("/api/admin/logout", (req, res) => {
  res.setHeader("Set-Cookie", clearSessionCookieHeader(isSecureRequest(req)));
  res.json({ ok: true });
});

app.get("/api/admin/session", (req, res) => {
  const cookie = readSessionCookie(req.headers.cookie);
  const authenticated = Boolean(auth.adminPassword) && verifySessionCookieValue(cookie, auth.sessionSecret);
  res.json({
    authenticated,
    setupError: auth.setupError,
  });
});

app.get("/api/push/public-key", (_req, res) => {
  res.json({ publicKey: push.publicKey });
});

app.post("/api/push/subscribe", (req, res) => {
  const parsed = validatePushSubscription(req.body);
  if (!parsed.ok) {
    res.status(400).json({ error: parsed.error });
    return;
  }
  const ua = typeof req.headers["user-agent"] === "string" ? req.headers["user-agent"] : null;
  push.upsertSubscription({
    endpoint: parsed.value.endpoint,
    p256dh: parsed.value.keys.p256dh,
    auth: parsed.value.keys.auth,
    userAgent: ua,
  });
  res.json({ ok: true });
});

app.post("/api/push/unsubscribe", (req, res) => {
  const parsed = validateUnsubscribe(req.body);
  if (!parsed.ok) {
    res.status(400).json({ error: parsed.error });
    return;
  }
  push.removeSubscription(parsed.endpoint);
  res.json({ ok: true });
});

app.get("/api/admin/status", requireAdmin, (_req, res) => {
  res.json(adminState());
});

app.post("/api/admin/teaser-mode", requireAdmin, (req, res) => {
  const mode = normalizeTeaserMode(req.body?.mode);
  if (!mode) {
    res.status(400).json({ error: "Mode must be far, close, high, or extra_high" });
    return;
  }
  db.setTeaserMode(mode);
  teaser.setMode(mode);
  broadcastState();
  res.json(adminState());
});

app.post("/api/admin/location", requireAdmin, (req, res) => {
  const location = normalizeSantaLocation(req.body?.location);
  if (!location) {
    res.status(400).json({ error: "Location must be north_pole or human_world" });
    return;
  }
  db.setSantaLocation(location);
  broadcastState();
  res.json(adminState());
});

app.post("/api/admin/test-push", requireAdmin, async (_req, res) => {
  try {
    const result = await push.sendAlertToAll(TEST_PUSH_PAYLOAD);
    res.json({ ok: true, ...result });
  } catch {
    res.status(500).json({ error: "Could not send test alert" });
  }
});

app.post("/api/admin/start", requireAdmin, (req, res) => {
  const durationMs = normalizeDurationMs(req.body?.durationMs);
  teaser.cancel();
  db.start(durationMs);
  broadcastState();
  res.json(liveState());
});

app.post("/api/admin/stop", requireAdmin, (_req, res) => {
  db.stop();
  teaser.cancel();
  broadcastState();
  res.json(liveState());
});

const distDir = path.join(ROOT, "dist");

function resolvePublicFile(name: string): string | null {
  const distFile = path.join(distDir, name);
  if (fs.existsSync(distFile)) return distFile;
  const publicFile = path.join(ROOT, "public", name);
  if (fs.existsSync(publicFile)) return publicFile;
  return null;
}

app.get("/sw.js", (_req, res) => {
  const file = resolvePublicFile("sw.js");
  if (!file) {
    res.status(404).type("text/plain").send("Not found");
    return;
  }
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Service-Worker-Allowed", "/");
  res.type("application/javascript").send(fs.readFileSync(file, "utf8"));
});

app.get("/manifest.webmanifest", (_req, res) => {
  const file = resolvePublicFile("manifest.webmanifest");
  if (!file) {
    res.status(404).type("text/plain").send("Not found");
    return;
  }
  res.setHeader("Cache-Control", "no-cache");
  res.type("application/manifest+json").send(fs.readFileSync(file, "utf8"));
});

if (fs.existsSync(distDir)) {
  app.use(express.static(distDir, { index: false, maxAge: "1h" }));
}

app.get("/robots.txt", (_req, res) => {
  const robots = path.join(ROOT, "public", "robots.txt");
  if (fs.existsSync(robots)) {
    res.type("text/plain").send(fs.readFileSync(robots, "utf8"));
    return;
  }
  res.type("text/plain").send("User-agent: *\nDisallow: /admin\n");
});

app.use((req, res, next) => {
  if (req.method !== "GET" && req.method !== "HEAD") {
    next();
    return;
  }
  if (req.path.startsWith("/api/")) {
    next();
    return;
  }
  const index = path.join(distDir, "index.html");
  if (!fs.existsSync(index)) {
    res.status(503).type("text/plain").send("Santa Radar is still building. Run npm run build.");
    return;
  }
  if (req.path === "/admin" || req.path.startsWith("/admin/")) {
    res.setHeader("X-Robots-Tag", "noindex, nofollow");
  }
  res.sendFile(index);
});

app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  console.error(err);
  res.status(500).json({ error: "Internal error" });
});

const server = http.createServer(app);

const tick = setInterval(() => {
  const row = db.getRow();
  if (!row.active) teaser.snapshot();
  void push.maybeNotify(row);
  if (sseClients.size > 0) broadcastState();
}, 250);

server.listen(PORT, "0.0.0.0", () => {
  console.log(`[santa-radar] listening on 0.0.0.0:${PORT}  data=${DATA_DIR}`);
  if (auth.setupError) console.warn(`[santa-radar] ${auth.setupError}`);
});

function shutdown() {
  clearInterval(tick);
  for (const client of sseClients) {
    try {
      client.end();
    } catch {
      /* ignore */
    }
  }
  server.close(() => {
    db.close();
    push.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 1500).unref();
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
