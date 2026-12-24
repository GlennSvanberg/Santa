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
  idleSignal,
  TeaserEngine,
  type TeaserMode,
} from "../server/teaser.ts";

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
  migrated.close();

  const reopened = openDb(dataDir);
  assert(reopened.getRow().teaserMode === "close", "teaserMode survives reopen");
  reopened.close();

  const store = openPushStore(dataDir);
  assert(store.countSubscriptions() === 1, "push_subscriptions survive tracker migration");
  assert(store.listSubscriptions()[0]?.endpoint === "https://push.example/keep-me", "legacy subscription kept");
  store.close();

  const again = openDb(dataDir);
  assert(again.getRow().teaserMode === "close", "second open is idempotent");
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

    const unauth = await fetch(`${base}/api/admin/teaser-mode`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "close" }),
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
