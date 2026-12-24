import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium, type Page } from "playwright";

const ARTIFACTS = "/opt/cursor/artifacts";
const PORT = 3460;
const BASE = `http://127.0.0.1:${PORT}`;
const PASSWORD = "screenshot-admin-password";

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitFor(url: string) {
  for (let i = 0; i < 50; i++) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      /* retry */
    }
    await sleep(150);
  }
  throw new Error("server did not start");
}

async function assertClean(page: Page, label: string) {
  const overflow = await page.evaluate(() => {
    const doc = document.documentElement;
    return {
      scrollWidth: doc.scrollWidth,
      clientWidth: doc.clientWidth,
      bodyScroll: document.body.scrollWidth,
    };
  });
  if (overflow.scrollWidth > overflow.clientWidth + 1 || overflow.bodyScroll > overflow.clientWidth + 1) {
    throw new Error(`${label}: horizontal overflow ${JSON.stringify(overflow)}`);
  }

  const banned = await page.evaluate(() => {
    const hits: string[] = [];
    for (const el of document.querySelectorAll("*")) {
      const cls = typeof el.className === "string" ? el.className : "";
      if (/\bborder-l-[24]\b/.test(cls) || (cls.includes("inset-y-0") && cls.includes("left-0") && cls.includes("w-1"))) {
        hits.push(cls);
      }
      const style = getComputedStyle(el);
      const left = parseFloat(style.borderLeftWidth || "0");
      const right = parseFloat(style.borderRightWidth || "0");
      if (left >= 2 && left > right + 0.5) {
        hits.push(`thick-left-border:${el.tagName}:${left}`);
      }
    }
    return hits;
  });
  if (banned.length) throw new Error(`${label}: banned left accents ${banned.join(", ")}`);
}

async function main() {
  fs.mkdirSync(ARTIFACTS, { recursive: true });
  const dataDir = fs.mkdtempSync("/tmp/tomte-shot-");
  const child: ChildProcess = spawn("node", ["dist-server/index.js"], {
    env: {
      ...process.env,
      PORT: String(PORT),
      DATA_DIR: dataDir,
      NODE_ENV: "production",
      ADMIN_PASSWORD: PASSWORD,
      SESSION_SECRET: "screenshot-session-secret-value",
    },
    stdio: "inherit",
  });

  const errors: string[] = [];
  try {
    await waitFor(`${BASE}/api/health`);
    const browser = await chromium.launch({
      executablePath: process.env.CHROME_PATH || "/usr/bin/google-chrome",
      args: ["--no-sandbox", "--disable-gpu"],
    });

    const attach = (page: Page) => {
      page.on("console", (msg) => {
        if (msg.type() === "error") errors.push(`console: ${msg.text()}`);
      });
      page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));
    };

    const mobile = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
    attach(mobile);
    await mobile.goto(`${BASE}/`, { waitUntil: "load" });
    await sleep(400);
    await assertClean(mobile, "kid-standby");
    await mobile.screenshot({ path: path.join(ARTIFACTS, "kid-standby-390.png") });

    await mobile.goto(`${BASE}/admin`, { waitUntil: "load" });
    await sleep(300);
    await assertClean(mobile, "admin-login");
    await mobile.screenshot({ path: path.join(ARTIFACTS, "admin-login-390.png") });

    await mobile.fill("#password", PASSWORD);
    await mobile.click("button[type=submit]");
    await mobile.waitForSelector("text=Starta");

    const login = await fetch(`${BASE}/api/admin/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: PASSWORD }),
    });
    const cookie = (login.headers.getSetCookie?.()[0] || login.headers.get("set-cookie") || "").split(";")[0];

    // 30s ramp: ease-in 45% around ~16s. Use 30s and wait until signal ~45.
    await fetch(`${BASE}/api/admin/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ durationMs: 30_000 }),
    });

    const kid = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
    attach(kid);
    await kid.goto(`${BASE}/`, { waitUntil: "load" });

    for (let i = 0; i < 80; i++) {
      const state = (await (await fetch(`${BASE}/api/state`)).json()) as { signal: number };
      if (state.signal >= 43 && state.signal <= 50) break;
      await sleep(250);
    }
    await sleep(200);
    await assertClean(kid, "kid-approaching");
    await kid.screenshot({ path: path.join(ARTIFACTS, "kid-approaching-390.png") });

    await mobile.reload({ waitUntil: "load" });
    await mobile.waitForSelector("text=Stoppa");
    await sleep(200);
    await assertClean(mobile, "admin-panel");
    await mobile.screenshot({ path: path.join(ARTIFACTS, "admin-panel-390.png") });

    for (let i = 0; i < 80; i++) {
      const state = (await (await fetch(`${BASE}/api/state`)).json()) as { signal: number };
      if (state.signal >= 100) break;
      await sleep(250);
    }
    await sleep(300);
    await assertClean(kid, "kid-here");
    await kid.screenshot({ path: path.join(ARTIFACTS, "kid-here-390.png") });

    const desktop = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
    attach(desktop);
    await desktop.goto(`${BASE}/`, { waitUntil: "load" });
    await sleep(400);
    await assertClean(desktop, "kid-desktop");
    await desktop.screenshot({ path: path.join(ARTIFACTS, "kid-desktop-1280.png") });

    await browser.close();

    if (errors.length) {
      throw new Error(`Browser errors:\n${errors.join("\n")}`);
    }
    console.log("screenshots ok");
  } finally {
    child.kill("SIGTERM");
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
