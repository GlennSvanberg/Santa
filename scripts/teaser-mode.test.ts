import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openDb } from "../server/db.ts";
import { maybeNotifyRamp, openPushStore } from "../server/push.ts";
import {
  CLOSE_DEFAULTS,
  DEFAULTS,
  EXTRA_HIGH_CEILING,
  EXTRA_HIGH_FLOOR,
  extraHighStandbySignal,
  HIGH_CEILING,
  HIGH_FLOOR,
  highStandbySignal,
  idleSignal,
  TeaserEngine,
  type TeaserMode,
} from "../server/teaser.ts";
import { normalizeTeaserMode } from "../server/signal.ts";

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "santa-teaser-"));
}

async function waitFor(url: string, tries = 40) {
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      /* retry */
    }
    await sleep(150);
  }
  throw new Error(`Server did not start: ${url}`);
}

function cookieFrom(res: Response): string {
  const raw = res.headers.getSetCookie?.() ?? [];
  const header = raw[0] || res.headers.get("set-cookie") || "";
  return header.split(";")[0] || "";
}

function collectPeaks(engine: TeaserEngine, start: number, end: number, step = 50): number[] {
  const peaks: number[] = [];
  let inPulse = false;
  let pulseMax = 0;
  for (let t = start; t <= end; t += step) {
    const snap = engine.snapshot(t);
    if (snap.teaserStartedAt != null) {
      inPulse = true;
      pulseMax = Math.max(pulseMax, snap.signal, snap.teaserPeak);
    } else if (inPulse) {
      peaks.push(pulseMax);
      inPulse = false;
      pulseMax = 0;
    }
  }
  if (inPulse) peaks.push(pulseMax);
  return peaks;
}

function maxSignal(engine: TeaserEngine, start: number, end: number, step = 40): number {
  let max = 0;
  for (let t = start; t <= end; t += step) {
    max = Math.max(max, engine.snapshot(t).signal);
  }
  return max;
}

async function readSseState(url: string, timeoutMs = 2500): Promise<Record<string, unknown>> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ac.signal, headers: { Accept: "text/event-stream" } });
    assert(res.ok && res.body, "sse stream opened");
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const match = buf.match(/event: state\ndata: (.+)\n/);
      if (match?.[1]) {
        ac.abort();
        return JSON.parse(match[1]) as Record<string, unknown>;
      }
    }
    throw new Error("no SSE state event");
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  assert(DEFAULTS.peakMax <= 19, `far peakMax must stay <= 19, got ${DEFAULTS.peakMax}`);
  assert(CLOSE_DEFAULTS.peakMin >= 18, `close peakMin should be >= 18, got ${CLOSE_DEFAULTS.peakMin}`);
  assert(CLOSE_DEFAULTS.peakMax === 45, `close peakMax should be 45, got ${CLOSE_DEFAULTS.peakMax}`);

  const farIdle = idleSignal(1_700_000, "far");
  assert(farIdle >= 0 && farIdle <= 2.9, `far idle stays 0-2.8, got ${farIdle}`);
  const closeIdle = idleSignal(1_700_000, "close");
  assert(closeIdle >= 0 && closeIdle < 8, `close idle stays under 8 so scanning labels hold, got ${closeIdle}`);
  let closeIdleMax = 0;
  for (let t = 0; t < 20_000; t += 50) {
    closeIdleMax = Math.max(closeIdleMax, idleSignal(t, "close"));
  }
  assert(closeIdleMax > 5, `close idle should wobble livelier than far, max ${closeIdleMax}`);
  assert(closeIdleMax < 8, `close idle must stay < 8, max ${closeIdleMax}`);

  let n = 0;
  const rng = () => {
    n += 1;
    return (n % 10) / 10;
  };

  const farEngine = new TeaserEngine(DEFAULTS, 0, rng, "far");
  const farPeaks = collectPeaks(farEngine, 0, 180_000);
  assert(farPeaks.length >= 4, `far should produce several blips, got ${farPeaks.length}`);
  for (const peak of farPeaks) {
    assert(peak <= 19, `far peak must stay <= 19, got ${peak}`);
    assert(peak >= 11, `far peak should reach the calm 11-19 band, got ${peak}`);
  }
  assert(maxSignal(farEngine, 0, 180_000) <= 19, "far never exceeds 19%");

  n = 0;
  const closeEngine = new TeaserEngine(CLOSE_DEFAULTS, 0, rng, "close");
  const closePeaks = collectPeaks(closeEngine, 0, 180_000);
  assert(closePeaks.length >= 6, `close should blip more often, got ${closePeaks.length}`);
  let sawHigh = false;
  for (const peak of closePeaks) {
    assert(peak <= 45, `close peak must never exceed 45, got ${peak}`);
    assert(peak >= 18, `close peak should be at least 18, got ${peak}`);
    if (peak >= 40) sawHigh = true;
  }
  assert(sawHigh, `close should produce peaks up to 45, peaks=${closePeaks.join(",")}`);
  assert(maxSignal(closeEngine, 0, 180_000) <= 45, "close never exceeds 45%");

  assert(normalizeTeaserMode("high") === "high", "normalize accepts high");
  assert(normalizeTeaserMode("extra_high") === "extra_high", "normalize accepts extra_high");
  assert(normalizeTeaserMode("near") == null, "normalize rejects invalid modes");
  assert(HIGH_FLOOR === 30 && HIGH_CEILING === 60, "high band is 30-60");
  assert(EXTRA_HIGH_FLOOR === 50 && EXTRA_HIGH_CEILING === 80, "extra high band is 50-80");

  const highEngine = new TeaserEngine(undefined, 0, rng, "high");
  let highMin = 100;
  let highMax = 0;
  let sawHighLow = false;
  let sawHighPeak = false;
  for (let t = 0; t <= 90_000; t += 40) {
    const snap = highEngine.snapshot(t);
    highMin = Math.min(highMin, snap.signal);
    highMax = Math.max(highMax, snap.signal);
    assert(snap.signal >= 30, `high signal never below 30, got ${snap.signal} at ${t}`);
    assert(snap.signal <= 60, `high signal never above 60, got ${snap.signal} at ${t}`);
    assert(snap.teaser === true, "high standby stays in teaser");
    assert(snap.teaserStartedAt == null, "high mode is continuous, not a discrete blip");
    if (snap.signal >= 30 && snap.signal <= 38) sawHighLow = true;
    if (snap.signal >= 50 && snap.signal <= 60) sawHighPeak = true;
  }
  assert(sawHighLow, `high should ease toward 30-38, min=${highMin}`);
  assert(sawHighPeak, `high should surge toward 50-60, max=${highMax}`);
  assert(highMin >= 30 && highMax <= 60, `high stayed in band ${highMin}-${highMax}`);

  const highIdle = idleSignal(1_700_000, "high");
  assert(highIdle >= 30 && highIdle <= 60, `high idleSignal stays in 30-60, got ${highIdle}`);
  assert(highStandbySignal(0) >= 30 && highStandbySignal(0) <= 60, "high wave starts inside the band");

  const extraEngine = new TeaserEngine(undefined, 0, rng, "extra_high");
  let extraMin = 100;
  let extraMax = 0;
  let sawExtraLow = false;
  let sawExtraPeak = false;
  for (let t = 0; t <= 90_000; t += 40) {
    const snap = extraEngine.snapshot(t);
    extraMin = Math.min(extraMin, snap.signal);
    extraMax = Math.max(extraMax, snap.signal);
    assert(snap.signal >= 50, `extra_high signal never below 50, got ${snap.signal} at ${t}`);
    assert(snap.signal <= 80, `extra_high signal never above 80, got ${snap.signal} at ${t}`);
    assert(snap.teaser === true, "extra_high standby stays in teaser");
    assert(snap.teaserStartedAt == null, "extra_high mode is continuous, not a discrete blip");
    if (snap.signal >= 50 && snap.signal <= 58) sawExtraLow = true;
    if (snap.signal >= 70 && snap.signal <= 80) sawExtraPeak = true;
  }
  assert(sawExtraLow, `extra_high should ease toward 50-58, min=${extraMin}`);
  assert(sawExtraPeak, `extra_high should surge toward 70-80, max=${extraMax}`);
  assert(extraMin >= 50 && extraMax <= 80, `extra_high stayed in band ${extraMin}-${extraMax}`);

  const extraIdle = idleSignal(1_700_000, "extra_high");
  assert(extraIdle >= 50 && extraIdle <= 80, `extra_high idleSignal stays in 50-80, got ${extraIdle}`);
  assert(
    extraHighStandbySignal(0) >= 50 && extraHighStandbySignal(0) <= 80,
    "extra_high wave starts inside the band",
  );

  const intoHigh = new TeaserEngine(DEFAULTS, 0, () => 0.5, "far");
  intoHigh.snapshot(1_000);
  intoHigh.setMode("high", 2_000);
  const jumped = intoHigh.snapshot(2_000);
  assert(jumped.signal >= 30 && jumped.signal <= 60, `switching into high jumps into 30-60 immediately, got ${jumped.signal}`);

  const intoExtra = new TeaserEngine(DEFAULTS, 0, () => 0.5, "far");
  intoExtra.snapshot(1_000);
  intoExtra.setMode("extra_high", 2_000);
  const jumpedExtra = intoExtra.snapshot(2_000);
  assert(
    jumpedExtra.signal >= 50 && jumpedExtra.signal <= 80,
    `switching into extra_high jumps into 50-80 immediately, got ${jumpedExtra.signal}`,
  );

  const switchEngine = new TeaserEngine(DEFAULTS, 0, () => 0.5, "far");
  switchEngine.snapshot(1_000);
  switchEngine.setMode("close", 2_000);
  let switchedAt: number | null = null;
  for (let t = 2_000; t <= 7_000; t += 50) {
    const snap = switchEngine.snapshot(t);
    if (snap.teaserStartedAt != null) {
      switchedAt = t;
      break;
    }
  }
  assert(switchedAt != null, "switching far -> close should start a blip promptly");
  assert(switchedAt! - 2_000 <= 5_000, `close blip should start within 5s, started after ${switchedAt! - 2_000}ms`);
  assert(switchedAt! - 2_000 >= 2_000, `close blip should wait ~2s so it feels intentional, started after ${switchedAt! - 2_000}ms`);

  const dataDir = tempDir();
  const legacy = new DatabaseSync(path.join(dataDir, "santa.db"));
  legacy.exec(`
    CREATE TABLE tracker (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      active INTEGER NOT NULL DEFAULT 0,
      started_at INTEGER,
      duration_ms INTEGER NOT NULL DEFAULT 60000,
      updated_at INTEGER NOT NULL
    );
    INSERT INTO tracker (id, active, started_at, duration_ms, updated_at)
      VALUES (1, 0, NULL, 60000, 1700000000000);
    CREATE TABLE push_subscriptions (
      endpoint TEXT PRIMARY KEY,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      user_agent TEXT,
      created_at INTEGER NOT NULL
    );
    INSERT INTO push_subscriptions (endpoint, p256dh, auth, user_agent, created_at)
      VALUES ('https://push.example/keep-me', 'p256', 'auth', 'legacy', 1700000000000);
  `);
  legacy.close();

  const migrated = openDb(dataDir);
  const row = migrated.getRow();
  assert(row.active === false, "migration preserves inactive tracker");
  assert(row.durationMs === 60_000, "migration preserves duration");
  assert(row.teaserMode === "far", `legacy rows default to far, got ${row.teaserMode}`);
  migrated.setTeaserMode("close");
  assert(migrated.getRow().teaserMode === "close", "setTeaserMode persists close");
  migrated.setTeaserMode("high");
  assert(migrated.getRow().teaserMode === "high", "setTeaserMode persists high");
  migrated.setTeaserMode("extra_high");
  assert(migrated.getRow().teaserMode === "extra_high", "setTeaserMode persists extra_high");
  migrated.close();

  const reopened = openDb(dataDir);
  assert(reopened.getRow().teaserMode === "extra_high", "teaserMode extra_high survives reopen");
  reopened.close();

  const store = openPushStore(dataDir);
  assert(store.countSubscriptions() === 1, "push_subscriptions survive tracker migration");
  assert(store.listSubscriptions()[0]?.endpoint === "https://push.example/keep-me", "legacy subscription kept");
  store.close();

  const again = openDb(dataDir);
  assert(again.getRow().teaserMode === "extra_high", "second open is idempotent");
  again.close();
  fs.rmSync(dataDir, { recursive: true, force: true });

  const notifyDir = tempDir();
  const notifyStore = openPushStore(notifyDir);
  let sends = 0;
  const send = async () => {
    sends += 1;
    return { sent: 1, removed: 0, total: 1 };
  };
  const idleRow = { active: false, startedAt: null, durationMs: 60_000, updatedAt: 0, teaserMode: "close" as TeaserMode };
  const farNotify = await maybeNotifyRamp(notifyStore, idleRow, Date.now(), send);
  assert(farNotify === false, "inactive far/close standby never notifies");
  const closeBlipRow = { active: false, startedAt: null, durationMs: 60_000, updatedAt: 0, teaserMode: "close" as TeaserMode };
  const closeNotify = await maybeNotifyRamp(notifyStore, closeBlipRow, Date.now(), send);
  assert(closeNotify === false, "close teaser blip never notifies");
  const highRow = { active: false, startedAt: null, durationMs: 60_000, updatedAt: 0, teaserMode: "high" as TeaserMode };
  const highNotify = await maybeNotifyRamp(notifyStore, highRow, Date.now(), send);
  assert(highNotify === false, "high standby never notifies");
  const extraRow = { active: false, startedAt: null, durationMs: 60_000, updatedAt: 0, teaserMode: "extra_high" as TeaserMode };
  const extraNotify = await maybeNotifyRamp(notifyStore, extraRow, Date.now(), send);
  assert(extraNotify === false, "extra_high standby never notifies");
  assert(sends === 0, `push sender must stay unused for teasers, got ${sends}`);
  notifyStore.close();
  fs.rmSync(notifyDir, { recursive: true, force: true });

  const serverDir = tempDir();
  const port = 3458;
  const env = {
    ...process.env,
    PORT: String(port),
    DATA_DIR: serverDir,
    NODE_ENV: "production",
    ADMIN_PASSWORD: "teaser-mode-password",
    SESSION_SECRET: "teaser-mode-session-secret",
    TEASER_IDLE_MIN_MS: "200",
    TEASER_IDLE_MAX_MS: "250",
    TEASER_PULSE_MIN_MS: "1200",
    TEASER_PULSE_MAX_MS: "1400",
  };
  const child: ChildProcess = spawn(process.execPath, ["--import", "tsx", "server/index.ts"], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let logs = "";
  child.stdout?.on("data", (d) => {
    logs += d.toString();
  });
  child.stderr?.on("data", (d) => {
    logs += d.toString();
  });

  try {
    const base = `http://127.0.0.1:${port}`;
    await waitFor(`${base}/api/health`);

    const publicState = (await (await fetch(`${base}/api/state`)).json()) as Record<string, unknown>;
    assert(!("teaserMode" in publicState), "kids /api/state must not reveal teaserMode");
    const sse0 = await readSseState(`${base}/api/stream`);
    assert(!("teaserMode" in sse0), "kids /api/stream must not reveal teaserMode");

    const unauth = await fetch(`${base}/api/admin/teaser-mode`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "high" }),
    });
    assert(unauth.status === 401, `unauth teaser-mode => 401, got ${unauth.status}`);

    const login = await fetch(`${base}/api/admin/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: "teaser-mode-password" }),
    });
    assert(login.ok, "login ok");
    const cookie = cookieFrom(login);

    const status0 = (await (
      await fetch(`${base}/api/admin/status`, { headers: { Cookie: cookie } })
    ).json()) as { teaserMode?: string };
    assert(status0.teaserMode === "far", `default teaserMode far, got ${status0.teaserMode}`);

    const bad = await fetch(`${base}/api/admin/teaser-mode`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ mode: "near" }),
    });
    assert(bad.status === 400, `invalid mode => 400, got ${bad.status}`);
    const badBody = (await bad.json()) as { error?: string };
    assert(
      badBody.error === "Mode must be far, close, high, or extra_high",
      `invalid mode error lists all four modes, got ${badBody.error}`,
    );

    const missing = await fetch(`${base}/api/admin/teaser-mode`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({}),
    });
    assert(missing.status === 400, `missing mode => 400, got ${missing.status}`);

    await fetch(`${base}/api/push/subscribe`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        endpoint: "https://push.example/teaser-mode-sub",
        keys: { p256dh: "c2056dh", auth: "cauth" },
      }),
    });

    const setClose = await fetch(`${base}/api/admin/teaser-mode`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ mode: "close" }),
    });
    assert(setClose.ok, `set close ok, got ${setClose.status}`);
    const closeBody = (await setClose.json()) as { teaserMode?: string; active?: boolean };
    assert(closeBody.teaserMode === "close", "POST returns close");
    assert(closeBody.active === false, "setting close does not start the real ramp");

    const statusClose = (await (
      await fetch(`${base}/api/admin/status`, { headers: { Cookie: cookie } })
    ).json()) as { teaserMode?: string };
    assert(statusClose.teaserMode === "close", "admin status exposes close");

    let sawCloseBlip = false;
    let maxClose = 0;
    for (let i = 0; i < 140; i++) {
      const s = (await (await fetch(`${base}/api/state`)).json()) as {
        active: boolean;
        teaser: boolean;
        signal: number;
      };
      maxClose = Math.max(maxClose, s.signal);
      assert(s.active === false, "close teaser is not the real ramp");
      assert(s.signal <= 45, `close live signal never exceeds 45, got ${s.signal}`);
      if (s.teaser && s.signal >= 25) {
        sawCloseBlip = true;
        break;
      }
      await sleep(80);
    }
    assert(sawCloseBlip, `close mode should produce a 25-45% blip, max=${maxClose}`);

    const dbAfterClose = openDb(serverDir);
    assert(dbAfterClose.getRow().teaserMode === "close", "close mode persisted in sqlite");
    dbAfterClose.close();
    const pushAfterClose = openPushStore(serverDir);
    assert(pushAfterClose.getNotifiedStartedAt() == null, "close blips must not set notified_started_at");
    pushAfterClose.close();

    const setFar = await fetch(`${base}/api/admin/teaser-mode`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ mode: "far" }),
    });
    assert(setFar.ok, "set far ok");

    let farMax = 0;
    for (let i = 0; i < 40; i++) {
      const s = (await (await fetch(`${base}/api/state`)).json()) as { signal: number; active: boolean };
      farMax = Math.max(farMax, s.signal);
      assert(s.active === false, "far remains standby");
      assert(s.signal <= 19, `far live signal never exceeds 19, got ${s.signal}`);
      await sleep(80);
    }

    const start = await fetch(`${base}/api/admin/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ durationMs: 30_000 }),
    });
    assert(start.ok, "start ok");
    const started = (await start.json()) as { active: boolean; signal: number };
    assert(started.active === true, "START takes over immediately");

    await fetch(`${base}/api/admin/teaser-mode`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ mode: "close" }),
    });
    const duringRamp = (await (await fetch(`${base}/api/state`)).json()) as { active: boolean };
    assert(duringRamp.active === true, "changing teaser mode does not cancel the real ramp");

    const stop = await fetch(`${base}/api/admin/stop`, { method: "POST", headers: { Cookie: cookie } });
    assert(stop.ok, "stop ok");
    const stopped = (await stop.json()) as { active: boolean; teaserMode?: string };
    assert(stopped.active === false, "STOP returns to standby");
    const afterStop = (await (
      await fetch(`${base}/api/admin/status`, { headers: { Cookie: cookie } })
    ).json()) as { teaserMode?: string; active?: boolean };
    assert(afterStop.active === false, "standby after stop");
    assert(afterStop.teaserMode === "close", "STOP keeps the selected closer mode");

    const setHigh = await fetch(`${base}/api/admin/teaser-mode`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ mode: "high" }),
    });
    assert(setHigh.ok, `set high ok, got ${setHigh.status}`);
    const highBody = (await setHigh.json()) as { teaserMode?: string; active?: boolean; signal?: number };
    assert(highBody.teaserMode === "high", "POST returns high");
    assert(highBody.active === false, "setting high does not start the real ramp");
    assert((highBody.signal ?? 0) >= 30 && (highBody.signal ?? 0) <= 60, `high jumps into 30-60 immediately, got ${highBody.signal}`);

    const publicHigh = (await (await fetch(`${base}/api/state`)).json()) as Record<string, unknown> & {
      active: boolean;
      signal: number;
    };
    assert(!("teaserMode" in publicHigh), "kids /api/state must not reveal high teaserMode");
    assert(publicHigh.active === false, "high teaser is not the real ramp");
    assert(publicHigh.signal >= 30 && publicHigh.signal <= 60, `high live signal starts in 30-60, got ${publicHigh.signal}`);

    const statusHigh = (await (
      await fetch(`${base}/api/admin/status`, { headers: { Cookie: cookie } })
    ).json()) as { teaserMode?: string };
    assert(statusHigh.teaserMode === "high", "admin status exposes high");

    let liveHighMin = 100;
    let liveHighMax = 0;
    let sawLiveLow = false;
    let sawLivePeak = false;
    for (let i = 0; i < 160; i++) {
      const s = (await (await fetch(`${base}/api/state`)).json()) as {
        active: boolean;
        signal: number;
      };
      liveHighMin = Math.min(liveHighMin, s.signal);
      liveHighMax = Math.max(liveHighMax, s.signal);
      assert(s.active === false, "high remains standby");
      assert(s.signal >= 30 && s.signal <= 60, `high live signal stays in 30-60, got ${s.signal}`);
      if (s.signal >= 30 && s.signal <= 38) sawLiveLow = true;
      if (s.signal >= 50 && s.signal <= 60) sawLivePeak = true;
      if (sawLiveLow && sawLivePeak) break;
      await sleep(80);
    }
    assert(sawLiveLow, `high live signal should ease toward 30-38, min=${liveHighMin}`);
    assert(sawLivePeak, `high live signal should surge toward 50-60, max=${liveHighMax}`);

    const dbAfterHigh = openDb(serverDir);
    assert(dbAfterHigh.getRow().teaserMode === "high", "high mode persisted in sqlite");
    dbAfterHigh.close();
    const pushAfterHigh = openPushStore(serverDir);
    assert(pushAfterHigh.getNotifiedStartedAt() == null, "high standby must not set notified_started_at");
    pushAfterHigh.close();

    const startFromHigh = await fetch(`${base}/api/admin/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ durationMs: 30_000 }),
    });
    assert(startFromHigh.ok, "start from high ok");
    const startedFromHigh = (await startFromHigh.json()) as { active: boolean };
    assert(startedFromHigh.active === true, "START takes over immediately from high");

    const stopFromHigh = await fetch(`${base}/api/admin/stop`, { method: "POST", headers: { Cookie: cookie } });
    assert(stopFromHigh.ok, "stop from high ok");
    const afterHighStop = (await (
      await fetch(`${base}/api/admin/status`, { headers: { Cookie: cookie } })
    ).json()) as { teaserMode?: string; active?: boolean; signal?: number };
    assert(afterHighStop.active === false, "standby after stop from high");
    assert(afterHighStop.teaserMode === "high", "STOP keeps the selected high mode");
    const resumedHigh = (await (await fetch(`${base}/api/state`)).json()) as { signal: number; active: boolean };
    assert(resumedHigh.active === false, "high resumes as standby");
    assert(resumedHigh.signal >= 30 && resumedHigh.signal <= 60, `STOP returns to high 30-60, got ${resumedHigh.signal}`);

    const setExtra = await fetch(`${base}/api/admin/teaser-mode`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ mode: "extra_high" }),
    });
    assert(setExtra.ok, `set extra_high ok, got ${setExtra.status}`);
    const extraBody = (await setExtra.json()) as { teaserMode?: string; active?: boolean; signal?: number };
    assert(extraBody.teaserMode === "extra_high", "POST returns extra_high");
    assert(extraBody.active === false, "setting extra_high does not start the real ramp");
    assert(
      (extraBody.signal ?? 0) >= 50 && (extraBody.signal ?? 0) <= 80,
      `extra_high jumps into 50-80 immediately, got ${extraBody.signal}`,
    );

    const publicExtra = (await (await fetch(`${base}/api/state`)).json()) as Record<string, unknown> & {
      active: boolean;
      signal: number;
    };
    assert(!("teaserMode" in publicExtra), "kids /api/state must not reveal extra_high teaserMode");
    assert(publicExtra.active === false, "extra_high teaser is not the real ramp");
    assert(
      publicExtra.signal >= 50 && publicExtra.signal <= 80,
      `extra_high live signal starts in 50-80, got ${publicExtra.signal}`,
    );

    const sseExtra = await readSseState(`${base}/api/stream`);
    assert(!("teaserMode" in sseExtra), "kids /api/stream must not reveal extra_high teaserMode");

    const statusExtra = (await (
      await fetch(`${base}/api/admin/status`, { headers: { Cookie: cookie } })
    ).json()) as { teaserMode?: string };
    assert(statusExtra.teaserMode === "extra_high", "admin status exposes extra_high");

    let liveExtraMin = 100;
    let liveExtraMax = 0;
    let sawLiveExtraLow = false;
    let sawLiveExtraPeak = false;
    for (let i = 0; i < 180; i++) {
      const s = (await (await fetch(`${base}/api/state`)).json()) as {
        active: boolean;
        signal: number;
      };
      liveExtraMin = Math.min(liveExtraMin, s.signal);
      liveExtraMax = Math.max(liveExtraMax, s.signal);
      assert(s.active === false, "extra_high remains standby");
      assert(s.signal >= 50 && s.signal <= 80, `extra_high live signal stays in 50-80, got ${s.signal}`);
      if (s.signal >= 50 && s.signal <= 64) sawLiveExtraLow = true;
      if (s.signal >= 65 && s.signal <= 80) sawLiveExtraPeak = true;
      if (sawLiveExtraLow && sawLiveExtraPeak) break;
      await sleep(80);
    }
    assert(sawLiveExtraLow, `extra_high live signal should ease toward 50-64, min=${liveExtraMin}`);
    assert(sawLiveExtraPeak, `extra_high live signal should surge toward 65-80, max=${liveExtraMax}`);

    const dbAfterExtra = openDb(serverDir);
    assert(dbAfterExtra.getRow().teaserMode === "extra_high", "extra_high mode persisted in sqlite");
    dbAfterExtra.close();
    const pushAfterExtra = openPushStore(serverDir);
    assert(pushAfterExtra.getNotifiedStartedAt() == null, "extra_high standby must not set notified_started_at");
    pushAfterExtra.close();

    const startFromExtra = await fetch(`${base}/api/admin/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ durationMs: 30_000 }),
    });
    assert(startFromExtra.ok, "start from extra_high ok");
    const startedFromExtra = (await startFromExtra.json()) as { active: boolean };
    assert(startedFromExtra.active === true, "START takes over immediately from extra_high");

    const stopFromExtra = await fetch(`${base}/api/admin/stop`, { method: "POST", headers: { Cookie: cookie } });
    assert(stopFromExtra.ok, "stop from extra_high ok");
    const afterExtraStop = (await (
      await fetch(`${base}/api/admin/status`, { headers: { Cookie: cookie } })
    ).json()) as { teaserMode?: string; active?: boolean; signal?: number };
    assert(afterExtraStop.active === false, "standby after stop from extra_high");
    assert(afterExtraStop.teaserMode === "extra_high", "STOP keeps the selected extra_high mode");
    const resumedExtra = (await (await fetch(`${base}/api/state`)).json()) as { signal: number; active: boolean };
    assert(resumedExtra.active === false, "extra_high resumes as standby");
    assert(
      resumedExtra.signal >= 50 && resumedExtra.signal <= 80,
      `STOP returns to extra_high 50-80, got ${resumedExtra.signal}`,
    );

    console.log("teaser-mode tests ok");
  } catch (err) {
    console.error(logs);
    throw err;
  } finally {
    child.kill("SIGTERM");
    await sleep(200);
    if (!child.killed) child.kill("SIGKILL");
    child.stdout?.destroy();
    child.stderr?.destroy();
    fs.rmSync(serverDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
