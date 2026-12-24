import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { computeSignal, easeIn } from "../server/signal.ts";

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
  throw new Error(`Server startade inte: ${url}`);
}

function cookieFrom(res: Response): string {
  const raw = res.headers.getSetCookie?.() ?? [];
  const header = raw[0] || res.headers.get("set-cookie") || "";
  return header.split(";")[0] || "";
}

async function main() {
  // Unit: ramp math
  assert(computeSignal({ active: false, startedAt: Date.now(), durationMs: 60_000, updatedAt: 0 }) === 0, "inactive => 0");
  const started = 1_000_000;
  const mid = computeSignal({ active: true, startedAt: started, durationMs: 10_000, updatedAt: started }, started + 5_000);
  assert(mid > 0 && mid < 100, `mid ramp should be between 0 and 100, got ${mid}`);
  assert(mid < 50, `ease-in should stay under linear midpoint, got ${mid}`);
  const done = computeSignal({ active: true, startedAt: started, durationMs: 10_000, updatedAt: started }, started + 10_000);
  assert(done === 100, `completed ramp holds 100, got ${done}`);
  assert(easeIn(0) === 0 && easeIn(1) === 1, "ease endpoints");

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "tomte-"));
  const port = 3456;
  const env = {
    ...process.env,
    PORT: String(port),
    DATA_DIR: dataDir,
    NODE_ENV: "production",
    ADMIN_PASSWORD: "smoke-test-password",
    SESSION_SECRET: "smoke-test-session-secret-value",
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
    const healthBody = (await health.json()) as { ok: boolean };
    assert(healthBody.ok === true, "health body");
    assert(health.headers.get("x-content-type-options") === "nosniff", "nosniff");
    assert(health.headers.get("x-frame-options") === "DENY", "frame deny");
    assert(health.headers.get("referrer-policy") === "no-referrer", "referrer");

    const state0 = (await (await fetch(`${base}/api/state`)).json()) as { active: boolean; signal: number };
    assert(state0.active === false && state0.signal === 0, "initial standby");

    const unauth = await fetch(`${base}/api/admin/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ durationMs: 30_000 }),
    });
    assert(unauth.status === 401, `unauth start => 401, got ${unauth.status}`);

    const badLogin = await fetch(`${base}/api/admin/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: "fel" }),
    });
    assert(badLogin.status === 401, "bad login 401");

    const login = await fetch(`${base}/api/admin/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: "smoke-test-password" }),
    });
    assert(login.ok, `login ok, got ${login.status}`);
    const cookie = cookieFrom(login);
    assert(cookie.startsWith("tomte_admin="), `session cookie, got ${cookie}`);
    assert((login.headers.get("set-cookie") || "").toLowerCase().includes("httponly"), "HttpOnly");
    assert((login.headers.get("set-cookie") || "").toLowerCase().includes("samesite=lax"), "SameSite=Lax");

    const start = await fetch(`${base}/api/admin/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ durationMs: 30_000 }),
    });
    assert(start.ok, "start ok");
    const startedState = (await start.json()) as { active: boolean; signal: number };
    assert(startedState.active === true, "active after start");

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
    const stopped = (await stop.json()) as { active: boolean; signal: number };
    assert(stopped.active === false && stopped.signal === 0, "stop resets to 0");

    const after = (await (await fetch(`${base}/api/state`)).json()) as { active: boolean; signal: number };
    assert(after.active === false && after.signal === 0, "state reset");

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
