import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openDb } from "../server/db.ts";
import { maybeNotifyRamp, openPushStore } from "../server/push.ts";
import { normalizeSantaLocation, toLiveState, type TeaserMode } from "../server/signal.ts";

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "santa-location-"));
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

function baseRow(teaserMode: TeaserMode, santaLocation: "north_pole" | "human_world" = "north_pole") {
  return {
    active: false,
    startedAt: null,
    durationMs: 60_000,
    updatedAt: 0,
    teaserMode,
    santaLocation,
  };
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
  assert(normalizeSantaLocation("north_pole") === "north_pole", "normalize north_pole");
  assert(normalizeSantaLocation("human_world") === "human_world", "normalize human_world");
  assert(normalizeSantaLocation("close") == null, "normalize rejects teaser mode");
  assert(normalizeSantaLocation("HUMAN WORLD") == null, "normalize rejects labels");

  const farState = toLiveState(baseRow("far"), 0, 1_000);
  assert(farState.location === "north_pole", `toLiveState default north_pole, got ${farState.location}`);

  const closeState = toLiveState(baseRow("close"), 0, 1_000);
  assert(closeState.location === "north_pole", `close standby does not imply human_world, got ${closeState.location}`);

  const activeState = toLiveState(
    { ...baseRow("far"), active: true, startedAt: 500, durationMs: 60_000 },
    0,
    1_000,
  );
  assert(activeState.location === "north_pole", "active ramp does not imply human_world");

  const humanFar = toLiveState(baseRow("far", "human_world"), 0, 1_000);
  assert(humanFar.location === "human_world", "persisted human_world is public even on far standby");

  const humanActive = toLiveState(
    { ...baseRow("close", "human_world"), active: true, startedAt: 500, durationMs: 60_000 },
    0,
    1_000,
  );
  assert(humanActive.location === "human_world", "persisted human_world survives an active ramp");

  const dataDir = tempDir();
  const legacy = new DatabaseSync(path.join(dataDir, "santa.db"));
  legacy.exec(`
    CREATE TABLE tracker (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      active INTEGER NOT NULL DEFAULT 0,
      started_at INTEGER,
      duration_ms INTEGER NOT NULL DEFAULT 60000,
      teaser_mode TEXT NOT NULL DEFAULT 'far',
      updated_at INTEGER NOT NULL
    );
    INSERT INTO tracker (id, active, started_at, duration_ms, teaser_mode, updated_at)
      VALUES (1, 0, NULL, 90000, 'close', 1700000000000);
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
  assert(row.durationMs === 90_000, "migration preserves duration");
  assert(row.teaserMode === "close", `migration preserves teaser_mode, got ${row.teaserMode}`);
  assert(row.santaLocation === "north_pole", `legacy rows default santa_location north_pole, got ${row.santaLocation}`);
  migrated.setSantaLocation("human_world");
  assert(migrated.getRow().santaLocation === "human_world", "setSantaLocation persists human_world");
  migrated.close();

  const reopened = openDb(dataDir);
  assert(reopened.getRow().santaLocation === "human_world", "santa_location survives reopen");
  assert(reopened.getRow().teaserMode === "close", "teaser_mode still close after location change");
  reopened.close();

  const store = openPushStore(dataDir);
  assert(store.countSubscriptions() === 1, "push_subscriptions survive tracker migration");
  assert(store.listSubscriptions()[0]?.endpoint === "https://push.example/keep-me", "legacy subscription kept");
  store.close();

  const again = openDb(dataDir);
  assert(again.getRow().santaLocation === "human_world", "second open is idempotent");
  again.close();
  fs.rmSync(dataDir, { recursive: true, force: true });

  const notifyDir = tempDir();
  const notifyStore = openPushStore(notifyDir);
  let sends = 0;
  const send = async () => {
    sends += 1;
    return { sent: 1, removed: 0, total: 1 };
  };
  const humanIdle = {
    active: false,
    startedAt: null,
    durationMs: 60_000,
    updatedAt: 0,
    teaserMode: "far" as TeaserMode,
    santaLocation: "human_world" as const,
  };
  const humanNotify = await maybeNotifyRamp(notifyStore, humanIdle, Date.now(), send);
  assert(humanNotify === false, "human_world standby never notifies");
  assert(sends === 0, `push sender must stay unused for location toggles, got ${sends}`);
  notifyStore.close();
  fs.rmSync(notifyDir, { recursive: true, force: true });

  const serverDir = tempDir();
  const port = 3457;
  const env = {
    ...process.env,
    PORT: String(port),
    DATA_DIR: serverDir,
    NODE_ENV: "production",
    ADMIN_PASSWORD: "location-test-password",
    SESSION_SECRET: "location-test-session-secret",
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

    let state = (await (await fetch(`${base}/api/state`)).json()) as Record<string, unknown>;
    assert(!("teaserMode" in state), "/api/state must not leak teaserMode");
    assert(state.location === "north_pole", `default location north_pole, got ${state.location}`);

    const sse0 = await readSseState(`${base}/api/stream`);
    assert(!("teaserMode" in sse0), "/api/stream must not leak teaserMode");
    assert(sse0.location === "north_pole", "SSE default location north_pole");

    const unauth = await fetch(`${base}/api/admin/location`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ location: "human_world" }),
    });
    assert(unauth.status === 401, `unauth location => 401, got ${unauth.status}`);

    const login = await fetch(`${base}/api/admin/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: "location-test-password" }),
    });
    assert(login.ok, "login ok");
    const cookie = cookieFrom(login);

    const bad = await fetch(`${base}/api/admin/location`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ location: "workshop" }),
    });
    assert(bad.status === 400, `invalid location => 400, got ${bad.status}`);

    const missing = await fetch(`${base}/api/admin/location`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({}),
    });
    assert(missing.status === 400, `missing location => 400, got ${missing.status}`);

    await fetch(`${base}/api/push/subscribe`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        endpoint: "https://push.example/location-sub",
        keys: { p256dh: "c2056dh", auth: "cauth" },
      }),
    });

    const setClose = await fetch(`${base}/api/admin/teaser-mode`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ mode: "close" }),
    });
    assert(setClose.ok, "set close ok");

    state = (await (await fetch(`${base}/api/state`)).json()) as Record<string, unknown>;
    assert(!("teaserMode" in state), "teaserMode still hidden after mode switch");
    assert(state.location === "north_pole", `close standby keeps north_pole until toggled, got ${state.location}`);

    const setHuman = await fetch(`${base}/api/admin/location`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ location: "human_world" }),
    });
    assert(setHuman.ok, `set human_world ok, got ${setHuman.status}`);
    const humanBody = (await setHuman.json()) as { location?: string; teaserMode?: string; active?: boolean };
    assert(humanBody.location === "human_world", "POST returns human_world immediately");
    assert(humanBody.teaserMode === "close", "admin POST still exposes teaserMode");
    assert(humanBody.active === false, "toggling location does not start the ramp");

    state = (await (await fetch(`${base}/api/state`)).json()) as Record<string, unknown>;
    assert(!("teaserMode" in state), "teaserMode still hidden after location toggle");
    assert(state.location === "human_world", `public state is human_world, got ${state.location}`);

    const sseHuman = await readSseState(`${base}/api/stream`);
    assert(!("teaserMode" in sseHuman), "SSE still hides teaserMode after toggle");
    assert(sseHuman.location === "human_world", "SSE broadcasts human_world immediately");

    const adminHuman = (await (
      await fetch(`${base}/api/admin/status`, { headers: { Cookie: cookie } })
    ).json()) as { location?: string; teaserMode?: string };
    assert(adminHuman.location === "human_world", "admin status includes human_world location");
    assert(adminHuman.teaserMode === "close", "admin still sees teaserMode");

    const dbAfterHuman = openDb(serverDir);
    assert(dbAfterHuman.getRow().santaLocation === "human_world", "human_world persisted in sqlite");
    dbAfterHuman.close();
    const pushAfterHuman = openPushStore(serverDir);
    assert(pushAfterHuman.getNotifiedStartedAt() == null, "location toggle must not set notified_started_at");
    pushAfterHuman.close();

    const start = await fetch(`${base}/api/admin/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ durationMs: 30_000 }),
    });
    assert(start.ok, "start ok");
    const started = (await start.json()) as { active?: boolean; location?: string };
    assert(started.active === true, "ramp active");
    assert(started.location === "human_world", "START keeps the persisted human_world toggle");

    const setPoleDuringRamp = await fetch(`${base}/api/admin/location`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ location: "north_pole" }),
    });
    assert(setPoleDuringRamp.ok, "location can change during a ramp");
    const duringRamp = (await setPoleDuringRamp.json()) as { active?: boolean; location?: string };
    assert(duringRamp.active === true, "changing location does not cancel the ramp");
    assert(duringRamp.location === "north_pole", "ramp can show north_pole when toggled");

    const stop = await fetch(`${base}/api/admin/stop`, { method: "POST", headers: { Cookie: cookie } });
    assert(stop.ok, "stop ok");
    const stopped = (await stop.json()) as { active?: boolean; location?: string };
    assert(stopped.active === false, "back to standby");
    assert(stopped.location === "north_pole", "STOP keeps the persisted north_pole toggle");

    await fetch(`${base}/api/admin/teaser-mode`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ mode: "far" }),
    });
    state = (await (await fetch(`${base}/api/state`)).json()) as Record<string, unknown>;
    assert(state.location === "north_pole", `far again still north_pole, got ${state.location}`);

    const setHumanAgain = await fetch(`${base}/api/admin/location`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ location: "human_world" }),
    });
    assert(setHumanAgain.ok, "set human_world again");
    state = (await (await fetch(`${base}/api/state`)).json()) as Record<string, unknown>;
    assert(state.location === "human_world", "toggle to human_world is independent of far standby");

    console.log("santa-location tests ok");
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
