import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { generateVAPIDKeys, sendNotification, setVapidDetails } from "web-push";
import { computeSignal, type TrackerRow } from "./signal.js";

export const ALERT_SIGNAL_THRESHOLD = 20;
export const DEFAULT_VAPID_SUBJECT = "mailto:admin@santa.glennsvanberg.se";

export const SANTA_ALERT_PAYLOAD: PushPayload = {
  title: "Santa Signal Detected!",
  body: "Signal just crossed 20% — Santa may be getting close!",
  url: "/",
  tag: "santa-alert-20",
};

export const TEST_PUSH_PAYLOAD: PushPayload = {
  title: "Santa Radar Test",
  body: "Push notifications are working!",
  url: "/",
};

const MAX_ENDPOINT_LEN = 2048;
const MAX_KEY_LEN = 256;
const MAX_UA_LEN = 512;

export type PushPayload = {
  title: string;
  body: string;
  url: string;
  tag?: string;
};

export type VapidKeys = {
  publicKey: string;
  privateKey: string;
  subject: string;
};

export type StoredSubscription = {
  endpoint: string;
  keys: { p256dh: string; auth: string };
};

export type PushStore = {
  upsertSubscription: (sub: {
    endpoint: string;
    p256dh: string;
    auth: string;
    userAgent?: string | null;
  }) => void;
  removeSubscription: (endpoint: string) => boolean;
  listSubscriptions: () => StoredSubscription[];
  countSubscriptions: () => number;
  getNotifiedStartedAt: () => number | null;
  setNotifiedStartedAt: (startedAt: number) => void;
  close: () => void;
};

export type SendResult = { sent: number; removed: number; total: number };

export type ValidSubscription = {
  endpoint: string;
  keys: { p256dh: string; auth: string };
};

function asNumber(value: unknown, fallback = 0): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return fallback;
}

function envString(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const raw = env[name];
  if (raw == null) return undefined;
  const trimmed = raw.trim();
  return trimmed === "" ? undefined : trimmed;
}

function vapidSubject(env: NodeJS.ProcessEnv): string {
  return envString(env, "VAPID_SUBJECT") || DEFAULT_VAPID_SUBJECT;
}

function readPersistedVapid(file: string): { publicKey: string; privateKey: string } | null {
  if (!fs.existsSync(file)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as {
      publicKey?: unknown;
      privateKey?: unknown;
    };
    if (typeof parsed.publicKey === "string" && typeof parsed.privateKey === "string") {
      if (parsed.publicKey && parsed.privateKey) {
        return { publicKey: parsed.publicKey, privateKey: parsed.privateKey };
      }
    }
  } catch {
    /* regenerate below */
  }
  return null;
}

function persistVapid(file: string, keys: { publicKey: string; privateKey: string }) {
  fs.writeFileSync(file, `${JSON.stringify(keys, null, 2)}\n`, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
}

/** Load env VAPID keys, or persist a generated pair in DATA_DIR/vapid.json. Never logs the private key. */
export function loadVapidKeys(dataDir: string, env: NodeJS.ProcessEnv = process.env): VapidKeys {
  fs.mkdirSync(dataDir, { recursive: true });
  const subject = vapidSubject(env);
  const envPublic = envString(env, "VAPID_PUBLIC_KEY");
  const envPrivate = envString(env, "VAPID_PRIVATE_KEY");
  if (envPublic && envPrivate) {
    return { publicKey: envPublic, privateKey: envPrivate, subject };
  }

  const file = path.join(dataDir, "vapid.json");
  const existing = readPersistedVapid(file);
  if (existing) {
    try {
      fs.chmodSync(file, 0o600);
    } catch {
      /* ignore chmod failures on exotic filesystems */
    }
    return { ...existing, subject };
  }

  const generated = generateVAPIDKeys();
  persistVapid(file, generated);
  return { publicKey: generated.publicKey, privateKey: generated.privateKey, subject };
}

export function openPushStore(dataDir: string): PushStore {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, "santa.db");
  const db = new DatabaseSync(file);

  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    CREATE TABLE IF NOT EXISTS push_subscriptions (
      endpoint TEXT PRIMARY KEY,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      user_agent TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value INTEGER
    );
  `);

  const upsertStmt = db.prepare(`
    INSERT INTO push_subscriptions (endpoint, p256dh, auth, user_agent, created_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(endpoint) DO UPDATE SET
      p256dh = excluded.p256dh,
      auth = excluded.auth,
      user_agent = excluded.user_agent
  `);
  const deleteStmt = db.prepare("DELETE FROM push_subscriptions WHERE endpoint = ?");
  const listStmt = db.prepare("SELECT endpoint, p256dh, auth FROM push_subscriptions");
  const countStmt = db.prepare("SELECT COUNT(*) AS n FROM push_subscriptions");
  const getMetaStmt = db.prepare("SELECT value FROM meta WHERE key = ?");
  const setMetaStmt = db.prepare(`
    INSERT INTO meta (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `);

  return {
    upsertSubscription(sub) {
      const ua = sub.userAgent == null ? null : String(sub.userAgent).slice(0, MAX_UA_LEN);
      upsertStmt.run(sub.endpoint, sub.p256dh, sub.auth, ua, Date.now());
    },
    removeSubscription(endpoint: string) {
      const result = deleteStmt.run(endpoint);
      return Number(result.changes) > 0;
    },
    listSubscriptions() {
      const rows = listStmt.all() as Array<{ endpoint: string; p256dh: string; auth: string }>;
      return rows.map((row) => ({
        endpoint: row.endpoint,
        keys: { p256dh: row.p256dh, auth: row.auth },
      }));
    },
    countSubscriptions() {
      const row = countStmt.get() as { n: number | bigint } | undefined;
      return asNumber(row?.n, 0);
    },
    getNotifiedStartedAt() {
      const row = getMetaStmt.get("notified_started_at") as { value: number | bigint | null } | undefined;
      if (!row || row.value == null) return null;
      return asNumber(row.value);
    },
    setNotifiedStartedAt(startedAt: number) {
      setMetaStmt.run("notified_started_at", startedAt);
    },
    close() {
      db.close();
    },
  };
}

export function shouldNotifyRamp(
  row: TrackerRow,
  now: number,
  lastNotifiedStartedAt: number | null,
): boolean {
  if (!row.active || row.startedAt == null) return false;
  if (computeSignal(row, now) <= ALERT_SIGNAL_THRESHOLD) return false;
  if (lastNotifiedStartedAt === row.startedAt) return false;
  return true;
}

export async function maybeNotifyRamp(
  store: PushStore,
  row: TrackerRow,
  now: number,
  send: (payload: PushPayload) => Promise<SendResult>,
): Promise<boolean> {
  if (!shouldNotifyRamp(row, now, store.getNotifiedStartedAt())) return false;
  store.setNotifiedStartedAt(row.startedAt!);
  await send(SANTA_ALERT_PAYLOAD);
  return true;
}

function statusCodeOf(err: unknown): number | undefined {
  if (!err || typeof err !== "object" || !("statusCode" in err)) return undefined;
  const n = Number((err as { statusCode: unknown }).statusCode);
  return Number.isFinite(n) ? n : undefined;
}

export async function sendAlertToAll(store: PushStore, payload: PushPayload): Promise<SendResult> {
  const subscriptions = store.listSubscriptions();
  const body = JSON.stringify(payload);
  let sent = 0;
  let removed = 0;

  await Promise.all(
    subscriptions.map(async (subscription) => {
      try {
        await sendNotification(subscription, body);
        sent += 1;
      } catch (err) {
        const status = statusCodeOf(err);
        if (status === 404 || status === 410) {
          if (store.removeSubscription(subscription.endpoint)) removed += 1;
        }
      }
    }),
  );

  return { sent, removed, total: subscriptions.length };
}

function isHttpsEndpoint(endpoint: string): boolean {
  try {
    const url = new URL(endpoint);
    return url.protocol === "https:";
  } catch {
    return false;
  }
}

export function validatePushSubscription(
  body: unknown,
): { ok: true; value: ValidSubscription } | { ok: false; error: string } {
  if (!body || typeof body !== "object") {
    return { ok: false, error: "Invalid subscription" };
  }
  const raw = body as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
  if (typeof raw.endpoint !== "string" || raw.endpoint.length === 0 || raw.endpoint.length > MAX_ENDPOINT_LEN) {
    return { ok: false, error: "Invalid endpoint" };
  }
  if (!isHttpsEndpoint(raw.endpoint)) {
    return { ok: false, error: "Endpoint must be https" };
  }
  const p256dh = raw.keys?.p256dh;
  const auth = raw.keys?.auth;
  if (typeof p256dh !== "string" || p256dh.length === 0 || p256dh.length > MAX_KEY_LEN) {
    return { ok: false, error: "Invalid p256dh" };
  }
  if (typeof auth !== "string" || auth.length === 0 || auth.length > MAX_KEY_LEN) {
    return { ok: false, error: "Invalid auth" };
  }
  return { ok: true, value: { endpoint: raw.endpoint, keys: { p256dh, auth } } };
}

export function validateUnsubscribe(body: unknown): { ok: true; endpoint: string } | { ok: false; error: string } {
  if (!body || typeof body !== "object") return { ok: false, error: "Invalid unsubscribe" };
  const endpoint = (body as { endpoint?: unknown }).endpoint;
  if (typeof endpoint !== "string" || endpoint.length === 0 || endpoint.length > MAX_ENDPOINT_LEN) {
    return { ok: false, error: "Invalid endpoint" };
  }
  return { ok: true, endpoint };
}

export type PushService = PushStore & {
  publicKey: string;
  sendAlertToAll: (payload: PushPayload) => Promise<SendResult>;
  maybeNotify: (row: TrackerRow, now?: number) => Promise<boolean>;
};

export function createPushService(dataDir: string, env: NodeJS.ProcessEnv = process.env): PushService {
  const vapid = loadVapidKeys(dataDir, env);
  setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey);
  const store = openPushStore(dataDir);
  let inFlight = false;

  return {
    ...store,
    publicKey: vapid.publicKey,
    sendAlertToAll(payload) {
      return sendAlertToAll(store, payload);
    },
    async maybeNotify(row, now = Date.now()) {
      if (inFlight) return false;
      if (!shouldNotifyRamp(row, now, store.getNotifiedStartedAt())) return false;
      inFlight = true;
      try {
        return await maybeNotifyRamp(store, row, now, (payload) => sendAlertToAll(store, payload));
      } finally {
        inFlight = false;
      }
    },
  };
}
