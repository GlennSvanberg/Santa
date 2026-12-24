import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { labelFor } from "../server/copy.ts";
import { computeSignal, easeIn, toLiveState } from "../server/signal.ts";
import { DEFAULTS, idleSignal, TeaserEngine } from "../server/teaser.ts";
import { interpolateSignal, statusFor } from "../src/lib/status.ts";

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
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

async function main() {
  assert(computeSignal({ active: false, startedAt: Date.now(), durationMs: 60_000, updatedAt: 0 }) === 0, "inactive ramp => 0");
  const started = 1_000_000;
  const mid = computeSignal({ active: true, startedAt: started, durationMs: 10_000, updatedAt: started }, started + 5_000);
  assert(mid > 0 && mid < 100, `mid ramp should be between 0 and 100, got ${mid}`);
  assert(mid < 50, `ease-in should stay under linear midpoint, got ${mid}`);
  const done = computeSignal({ active: true, startedAt: started, durationMs: 10_000, updatedAt: started }, started + 10_000);
  assert(done === 100, `completed ramp holds 100, got ${done}`);
  assert(easeIn(0) === 0 && easeIn(1) === 1, "ease endpoints");

  const idle = idleSignal(1_700_000);
  assert(idle >= 0 && idle <= 2.9, `idle scanning stays near 0%, got ${idle}`);
  assert(labelFor(false, false, idle) === "SCANNING...", "idle label");
  assert(labelFor(false, true, 10) === "FAINT SIGNAL", "teaser faint at 10");
  assert(labelFor(false, true, 17) === "NEARBY?", "teaser nearby at 17");
  assert(statusFor(false, true, 10).label === "FAINT SIGNAL", "client teaser faint");
  assert(statusFor(false, true, 17).label === "NEARBY?", "client teaser nearby");

  const defaultEngine = new TeaserEngine(DEFAULTS, 0, () => 0.5);
  defaultEngine.snapshot(7_500);
  const defaultPeak = defaultEngine.snapshot(9_500);
  assert(defaultPeak.teaser === true, "default peak registers teaser at >= 8");
  assert(DEFAULTS.peakMax <= 19, `teaser peakMax must stay <= 19, got ${DEFAULTS.peakMax}`);
  assert(defaultPeak.signal >= DEFAULTS.peakMin && defaultPeak.signal <= DEFAULTS.peakMax, `peak in 11-19, got ${defaultPeak.signal}`);
  const afterDefaultPulse = defaultEngine.snapshot(16_000);
  assert(afterDefaultPulse.teaser === false, "teaser fades off");
  assert(afterDefaultPulse.signal <= 2.9, `idle after teaser near 0%, got ${afterDefaultPulse.signal}`);
  const teaserLive = toLiveState(
    { active: false, startedAt: null, durationMs: 60_000, updatedAt: 0 },
    0,
    0,
    defaultPeak,
  );
  const midTeaser = interpolateSignal(teaserLive, defaultPeak.teaserStartedAt! + 200, 0);
  assert(midTeaser <= DEFAULTS.peakMax, `interpolate caps at peak, got ${midTeaser}`);
  assert(labelFor(true, false, 90) === "VERY CLOSE", "ramp very close");
  assert(labelFor(true, false, 100) === "SANTA IS HERE!", "here label");

  let n = 0;
  const rng = () => {
    n += 1;
    return n % 2 === 0 ? 0.2 : 0.8;
  };
  const engine = new TeaserEngine(
    { idleMinMs: 100, idleMaxMs: 100, pulseMinMs: 800, pulseMaxMs: 800, peakMin: 40, peakMax: 40 },
    1_000,
    rng,
  );
  const quiet = engine.snapshot(5_050);
  assert(quiet.teaser === false, "starts quiet");
  assert(quiet.signal <= 2.9, "quiet signal");
  engine.snapshot(10_000);
  const pulsed = engine.snapshot(10_050);
  assert(pulsed.teaserStartedAt === 10_000, "pulse starts after boot idle");
  const peak = engine.snapshot(10_400);
  assert(peak.signal > 8 && peak.teaser === true, "custom peak marks teaser from 8%");
  assert(peak.signal <= 48, `custom config peak, got ${peak.signal}`);
  assert(peak.teaser === true, "teaser flag during pulse");
  const after = engine.snapshot(10_900);
  assert(after.teaser === false, "pulse ends");
  engine.cancel(20_000);
  const cancelled = engine.snapshot(20_010);
  assert(cancelled.teaser === false, "cancel drops teaser");

  const live = toLiveState(
    { active: false, startedAt: null, durationMs: 60_000, updatedAt: 0 },
    2,
    5_000,
    peak,
  );
  assert(live.active === false && live.teaser === true, "live teaser state");
  assert(live.label === "FAINT SIGNAL" || live.label === "NEARBY?", `live teaser label ${live.label}`);

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "santa-"));
  const port = 3456;
  const env = {
    ...process.env,
    PORT: String(port),
    DATA_DIR: dataDir,
    NODE_ENV: "production",
    ADMIN_PASSWORD: "smoke-test-password",
    SESSION_SECRET: "smoke-test-session-secret-value",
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

    const health = await fetch(`${base}/api/health`);
    assert(health.ok, "health ok");
    const healthBody = (await health.json()) as { ok: boolean; service?: string };
    assert(healthBody.ok === true, "health body");
    assert(healthBody.service === "santa-radar", "health service");
    assert(health.headers.get("x-content-type-options") === "nosniff", "nosniff");
    assert(health.headers.get("x-frame-options") === "DENY", "frame deny");
    assert(health.headers.get("referrer-policy") === "no-referrer", "referrer");

    const state0 = (await (await fetch(`${base}/api/state`)).json()) as {
      active: boolean;
      teaser: boolean;
      signal: number;
      label: string;
    };
    assert(state0.active === false, "initial inactive");
    assert(state0.signal <= 2.9, `initial scanning signal, got ${state0.signal}`);

    let sawTeaser = false;
    for (let i = 0; i < 150; i++) {
      const s = (await (await fetch(`${base}/api/state`)).json()) as { teaser: boolean; signal: number; active: boolean };
      if (s.teaser) {
        sawTeaser = true;
        assert(s.active === false, "teaser is not the real ramp");
        assert(s.signal <= 19, `teaser never exceeds 19%, got ${s.signal}`);
        break;
      }
      await sleep(80);
    }
    assert(sawTeaser, "ambient teaser pulse appears");

    const unauth = await fetch(`${base}/api/admin/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ durationMs: 30_000 }),
    });
    assert(unauth.status === 401, `unauth start => 401, got ${unauth.status}`);

    const badLogin = await fetch(`${base}/api/admin/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: "wrong" }),
    });
    assert(badLogin.status === 401, "bad login 401");
    const badBody = (await badLogin.json()) as { error?: string };
    assert(badBody.error === "Wrong password", "english login error");

    const login = await fetch(`${base}/api/admin/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: "smoke-test-password" }),
    });
    assert(login.ok, `login ok, got ${login.status}`);
    const cookie = cookieFrom(login);
    assert(cookie.startsWith("santa_admin="), `session cookie, got ${cookie}`);
    assert((login.headers.get("set-cookie") || "").toLowerCase().includes("httponly"), "HttpOnly");
    assert((login.headers.get("set-cookie") || "").toLowerCase().includes("samesite=lax"), "SameSite=Lax");
    const secureLogin = await fetch(`${base}/api/admin/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Forwarded-Proto": "https" },
      body: JSON.stringify({ password: "smoke-test-password" }),
    });
    assert(secureLogin.ok, "https login ok");
    assert((secureLogin.headers.get("set-cookie") || "").toLowerCase().includes("secure"), "Secure cookie on https");

    const start = await fetch(`${base}/api/admin/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ durationMs: 30_000 }),
    });
    assert(start.ok, "start ok");
    const startedState = (await start.json()) as { active: boolean; teaser: boolean; signal: number };
    assert(startedState.active === true, "active after start");
    assert(startedState.teaser === false, "start cancels teaser");

    await sleep(1200);
    const later = (await (await fetch(`${base}/api/state`)).json()) as { active: boolean; signal: number };
    assert(later.active === true, "still active");
    assert(later.signal > startedState.signal, `ramp increases: ${startedState.signal} -> ${later.signal}`);

    const sessionAnon = (await (await fetch(`${base}/api/admin/session`)).json()) as { authenticated: boolean };
    assert(sessionAnon.authenticated === false, "anon session");
    const sessionAuth = (await (await fetch(`${base}/api/admin/session`, { headers: { Cookie: cookie } })).json()) as {
      authenticated: boolean;
    };
    assert(sessionAuth.authenticated === true, "authed session");

    const adminStatus = await fetch(`${base}/api/admin/status`, { headers: { Cookie: cookie } });
    assert(adminStatus.ok, "admin status");

    const stop = await fetch(`${base}/api/admin/stop`, { method: "POST", headers: { Cookie: cookie } });
    assert(stop.ok, "stop ok");
    const stopped = (await stop.json()) as { active: boolean; teaser: boolean; signal: number };
    assert(stopped.active === false, "stop clears active");
    assert(stopped.signal <= 2.9, `stop returns to scanning, got ${stopped.signal}`);

    const afterStop = (await (await fetch(`${base}/api/state`)).json()) as { active: boolean; signal: number };
    assert(afterStop.active === false, "state inactive after stop");
    assert(afterStop.signal <= 19, "post-stop signal stays in teaser range");

    const vapidFile = path.join(dataDir, "vapid.json");
    assert(fs.existsSync(vapidFile), "vapid.json created on boot");
    assert((fs.statSync(vapidFile).mode & 0o777) === 0o600, "vapid.json is 0600");

    const pub = await fetch(`${base}/api/push/public-key`);
    assert(pub.ok, "public-key ok");
    const pubBody = (await pub.json()) as { publicKey?: string };
    assert(typeof pubBody.publicKey === "string" && pubBody.publicKey.length > 20, "publicKey present");

    const badSub = await fetch(`${base}/api/push/subscribe`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ endpoint: "http://insecure.example/x", keys: { p256dh: "a", auth: "b" } }),
    });
    assert(badSub.status === 400, `http subscribe rejected, got ${badSub.status}`);

    const sub = await fetch(`${base}/api/push/subscribe`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": "smoke-test" },
      body: JSON.stringify({
        endpoint: "https://push.example/smoke-sub",
        keys: { p256dh: "c2056dh", auth: "cauth" },
      }),
    });
    assert(sub.ok, `subscribe ok, got ${sub.status}`);
    const subBody = (await sub.json()) as { ok?: boolean };
    assert(subBody.ok === true, "subscribe body");

    const statusAfterSub = (await (
      await fetch(`${base}/api/admin/status`, { headers: { Cookie: cookie } })
    ).json()) as { pushSubscribers?: number };
    assert(statusAfterSub.pushSubscribers === 1, `pushSubscribers=1, got ${statusAfterSub.pushSubscribers}`);

    const unauthTest = await fetch(`${base}/api/admin/test-push`, { method: "POST" });
    assert(unauthTest.status === 401, `unauth test-push => 401, got ${unauthTest.status}`);

    const unsub = await fetch(`${base}/api/push/unsubscribe`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ endpoint: "https://push.example/smoke-sub" }),
    });
    assert(unsub.ok, "unsubscribe ok");
    const statusAfterUnsub = (await (
      await fetch(`${base}/api/admin/status`, { headers: { Cookie: cookie } })
    ).json()) as { pushSubscribers?: number };
    assert(statusAfterUnsub.pushSubscribers === 0, `pushSubscribers=0, got ${statusAfterUnsub.pushSubscribers}`);

    const sw = await fetch(`${base}/sw.js`);
    assert(sw.ok, "sw.js served");
    assert((sw.headers.get("cache-control") || "").includes("no-cache"), "sw.js no-cache");
    assert(sw.headers.get("service-worker-allowed") === "/", "Service-Worker-Allowed");
    const manifest = await fetch(`${base}/manifest.webmanifest`);
    assert(manifest.ok, "manifest served");
    assert((manifest.headers.get("content-type") || "").includes("application/manifest+json"), "manifest content-type");

    console.log("smoke ok");
  } catch (err) {
    console.error(logs);
    throw err;
  } finally {
    child.kill("SIGTERM");
    await sleep(200);
    if (!child.killed) child.kill("SIGKILL");
    child.stdout?.destroy();
    child.stderr?.destroy();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
