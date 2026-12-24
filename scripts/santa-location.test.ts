import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  deriveSantaLocation,
  toLiveState,
  type TeaserMode,
} from "../server/signal.ts";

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

function baseRow(teaserMode: TeaserMode) {
  return {
    active: false,
    startedAt: null,
    durationMs: 60_000,
    updatedAt: 0,
    teaserMode,
  };
}

async function main() {
  assert(deriveSantaLocation(false, "far") === "north_pole", "standby far => north_pole");
  assert(deriveSantaLocation(false, "close") === "human_world", "standby close => human_world");
  assert(deriveSantaLocation(true, "far") === "human_world", "active far => human_world");
  assert(deriveSantaLocation(true, "close") === "human_world", "active close => human_world");

  const farState = toLiveState(baseRow("far"), 0, 1_000);
  assert(farState.location === "north_pole", `toLiveState far => north_pole, got ${farState.location}`);

  const closeState = toLiveState(baseRow("close"), 0, 1_000);
  assert(closeState.location === "human_world", `toLiveState close => human_world, got ${closeState.location}`);

  const activeState = toLiveState(
    { ...baseRow("far"), active: true, startedAt: 500, durationMs: 60_000 },
    0,
    1_000,
  );
  assert(activeState.location === "human_world", "active ramp => human_world");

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

    const login = await fetch(`${base}/api/admin/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: "location-test-password" }),
    });
    assert(login.ok, "login ok");
    const cookie = cookieFrom(login);

    const setClose = await fetch(`${base}/api/admin/teaser-mode`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ mode: "close" }),
    });
    assert(setClose.ok, "set close ok");

    state = (await (await fetch(`${base}/api/state`)).json()) as Record<string, unknown>;
    assert(!("teaserMode" in state), "teaserMode still hidden after mode switch");
    assert(state.location === "human_world", `after close standby location human_world, got ${state.location}`);

    const adminClose = (await (
      await fetch(`${base}/api/admin/status`, { headers: { Cookie: cookie } })
    ).json()) as { location?: string; teaserMode?: string };
    assert(adminClose.location === "human_world", "admin status includes human_world location");
    assert(adminClose.teaserMode === "close", "admin still sees teaserMode");

    const start = await fetch(`${base}/api/admin/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ durationMs: 30_000 }),
    });
    assert(start.ok, "start ok");
    const started = (await start.json()) as { active?: boolean; location?: string };
    assert(started.active === true, "ramp active");
    assert(started.location === "human_world", "START broadcasts human_world");

    state = (await (await fetch(`${base}/api/state`)).json()) as Record<string, unknown>;
    assert(state.location === "human_world", "live ramp location human_world");

    const stop = await fetch(`${base}/api/admin/stop`, { method: "POST", headers: { Cookie: cookie } });
    assert(stop.ok, "stop ok");
    const stopped = (await stop.json()) as { active?: boolean; location?: string };
    assert(stopped.active === false, "back to standby");
    assert(stopped.location === "human_world", "STOP keeps human_world when close mode selected");

    await fetch(`${base}/api/admin/teaser-mode`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ mode: "far" }),
    });
    state = (await (await fetch(`${base}/api/state`)).json()) as Record<string, unknown>;
    assert(state.location === "north_pole", `far again => north_pole, got ${state.location}`);

    console.log("santa-location tests ok");
  } catch (err) {
    console.error(logs);
    throw err;
  } finally {
    child.kill("SIGTERM");
    await sleep(200);
    if (!child.killed) child.kill("SIGKILL");
    fs.rmSync(serverDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});