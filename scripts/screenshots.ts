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

async function pauseHumanWorldBlink(page: Page) {
  await page.evaluate(() => {
    for (const el of document.querySelectorAll(".santa-location.human-world, .santa-location.human-world .santa-location-dot")) {
      for (const anim of el.getAnimations()) {
        anim.currentTime = 0;
        anim.pause();
      }
    }
  });
}

async function pauseScreenAlertAtPeak(page: Page) {
  await page.evaluate(() => {
    const el = document.querySelector(".screen-alert-flash");
    if (!el) throw new Error("screen alert flash missing");
    for (const anim of el.getAnimations()) {
      anim.currentTime = 450;
      anim.pause();
    }
  });
}

async function assertPreviewCentered(page: Page) {
  const card = await page.locator(".preview-card").boundingBox();
  const pill = await page.locator(".preview-location").boundingBox();
  if (!card || !pill) throw new Error("preview location badge missing boxes");
  const cardMid = card.x + card.width / 2;
  const pillMid = pill.x + pill.width / 2;
  if (Math.abs(cardMid - pillMid) > 4) {
    throw new Error(`preview location badge not centered: cardMid=${cardMid} pillMid=${pillMid}`);
  }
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
  const dataDir = fs.mkdtempSync("/tmp/santa-shot-");
  const child: ChildProcess = spawn("node", ["dist-server/index.js"], {
    env: {
      ...process.env,
      PORT: String(PORT),
      DATA_DIR: dataDir,
      NODE_ENV: "production",
      ADMIN_PASSWORD: PASSWORD,
      SESSION_SECRET: "screenshot-session-secret-value",
      TEASER_IDLE_MIN_MS: "1800",
      TEASER_IDLE_MAX_MS: "2200",
      TEASER_PULSE_MIN_MS: "7000",
      TEASER_PULSE_MAX_MS: "8000",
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
    await sleep(500);
    const activate = await mobile.locator("text=Activate").count();
    if (activate) throw new Error("Activate button should be gone");
    const sweep = await mobile.locator(".radar-sweep").count();
    if (!sweep) throw new Error("radar sweep missing");
    await mobile.waitForSelector("text=SCANNING...");
    await mobile.waitForSelector("text=NORTH POLE");
    const soundOn = await mobile.locator("text=Sound On").count();
    if (soundOn) throw new Error("Sound On button should be gone");
    await mobile.waitForSelector("text=Notify Me");
    const notifyBox = await mobile.locator(".notify-pill").boundingBox();
    const radarBox = await mobile.locator(".radar-bezel").boundingBox();
    const footerBox = await mobile.locator(".kid-footer").boundingBox();
    if (!notifyBox || !radarBox || !footerBox) throw new Error("kid notify layout missing boxes");
    if (notifyBox.y < radarBox.y + radarBox.height - 1) {
      throw new Error(`Notify Me overlaps radar: notify=${JSON.stringify(notifyBox)} radar=${JSON.stringify(radarBox)}`);
    }
    if (notifyBox.y + notifyBox.height > footerBox.y + 1) {
      throw new Error(`Notify Me overlaps footer: notify=${JSON.stringify(notifyBox)} footer=${JSON.stringify(footerBox)}`);
    }
    await assertClean(mobile, "kid-scanning");
    await mobile.screenshot({ path: path.join(ARTIFACTS, "en-kid-scanning-390.png") });
    await mobile.screenshot({ path: path.join(ARTIFACTS, "kid-north-pole-390.png") });
    await mobile.screenshot({ path: path.join(ARTIFACTS, "en-kid-notify-390.png") });

    for (let i = 0; i < 80; i++) {
      const state = (await (await fetch(`${BASE}/api/state`)).json()) as { teaser: boolean; label: string; signal: number };
      if (state.teaser && (state.label === "FAINT SIGNAL" || state.label === "NEARBY?")) break;
      await sleep(150);
    }
    await sleep(250);
    await mobile.waitForFunction(() => {
      const text = document.body.innerText;
      return text.includes("FAINT SIGNAL") || text.includes("NEARBY?");
    });
    await assertClean(mobile, "kid-teaser");
    await mobile.screenshot({ path: path.join(ARTIFACTS, "en-kid-teaser-390.png") });

    await mobile.goto(`${BASE}/admin`, { waitUntil: "load" });
    await sleep(300);
    await assertClean(mobile, "admin-login");
    await mobile.waitForSelector("text=Admin Login");
    await mobile.fill("#password", PASSWORD);
    await mobile.click("button[type=submit]");
    await mobile.waitForSelector("text=Start");
    await mobile.waitForSelector("text=Standby · Far (0–19%)");
    await mobile.waitForSelector("text=Santa location");
    await mobile.waitForSelector("text=North Pole");
    await mobile.waitForSelector("text=Human World");
    await mobile.waitForSelector("text=Standby signal");
    await mobile.waitForSelector("text=Far (0–19%)");
    await mobile.waitForSelector("text=Closer (0–45%)");
    await mobile.waitForSelector("text=High (30–60%)");
    await mobile.waitForSelector("text=Extra High (50–80%)");
    await mobile.waitForSelector("text=Alerts still fire only on real START (>20%)");
    await mobile.waitForSelector("text=Alerts:");
    await mobile.waitForSelector("text=Send Test Alert");
    await mobile.waitForSelector("text=NORTH POLE");
    await assertPreviewCentered(mobile);
    await assertClean(mobile, "admin-panel");
    await mobile.screenshot({ path: path.join(ARTIFACTS, "en-admin-panel-390.png") });
    await mobile.screenshot({ path: path.join(ARTIFACTS, "en-admin-push-390.png") });
    await mobile.screenshot({ path: path.join(ARTIFACTS, "admin-far-standby-390.png") });
    await mobile.screenshot({ path: path.join(ARTIFACTS, "admin-north-pole-390.png") });

    await mobile.click('button.preset:has-text("Closer (0–45%)")');
    await mobile.waitForSelector("text=Standby · Closer (0–45%)");
    const stillPole = await mobile.locator("text=NORTH POLE").count();
    if (!stillPole) throw new Error("closer standby must not flip the location badge");
    await mobile.click('button.preset:has-text("Human World")');
    await mobile.waitForSelector("text=HUMAN WORLD");
    await mobile.waitForSelector('button.preset.selected:has-text("Human World")');
    await assertPreviewCentered(mobile);
    await pauseHumanWorldBlink(mobile);
    await assertClean(mobile, "admin-human-world-location");
    await mobile.screenshot({ path: path.join(ARTIFACTS, "admin-human-world-preview-390.png") });
    await mobile.screenshot({ path: path.join(ARTIFACTS, "admin-human-world-390.png") });

    let closerBlip = false;
    for (let i = 0; i < 160; i++) {
      const state = (await (await fetch(`${BASE}/api/state`)).json()) as { teaser: boolean; signal: number };
      if (state.teaser && state.signal >= 25 && state.signal <= 45) {
        closerBlip = true;
        break;
      }
      await sleep(150);
    }
    if (!closerBlip) throw new Error("closer mode did not produce a 25-45% blip for admin screenshot");
    await sleep(200);
    await assertClean(mobile, "admin-closer");
    await mobile.screenshot({ path: path.join(ARTIFACTS, "admin-closer-standby-390.png") });

    const kidCloser = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
    attach(kidCloser);
    await kidCloser.goto(`${BASE}/`, { waitUntil: "load" });
    await kidCloser.waitForSelector("text=HUMAN WORLD");
    await pauseHumanWorldBlink(kidCloser);
    await assertClean(kidCloser, "kid-human-world-location");
    await kidCloser.screenshot({ path: path.join(ARTIFACTS, "kid-human-world-390.png") });
    let kidCloserBlip = false;
    for (let i = 0; i < 160; i++) {
      const state = (await (await fetch(`${BASE}/api/state`)).json()) as { teaser: boolean; signal: number; active: boolean };
      if (!state.active && state.signal >= 30 && state.signal <= 45) {
        kidCloserBlip = true;
        break;
      }
      await sleep(150);
    }
    if (!kidCloserBlip) throw new Error("closer mode did not produce a 30-45% blip for kid screenshot");
    await sleep(200);
    const kidCloserText = await kidCloser.locator("body").innerText();
    if (kidCloserText.includes("Closer") || kidCloserText.includes("Far (0")) {
      throw new Error("kid screen must not reveal standby teaser mode");
    }
    await kidCloser.waitForSelector("text=Notify Me");
    await assertClean(kidCloser, "kid-closer");
    await kidCloser.screenshot({ path: path.join(ARTIFACTS, "kid-closer-blip-390.png") });
    await kidCloser.close();

    await mobile.click('button.preset:has-text("High (30–60%)")');
    await mobile.waitForSelector("text=Standby · High (30–60%)");
    await mobile.waitForSelector('button.preset.selected:has-text("High (30–60%)")');
    const highButtons = await mobile.locator(".preset-row.four .preset").count();
    if (highButtons !== 4) throw new Error(`expected 4 standby buttons, got ${highButtons}`);
    const highLayout = await mobile.evaluate(() => {
      const row = document.querySelector(".preset-row.four");
      if (!row) return { ok: false, reason: "missing four-button standby grid" };
      const buttons = [...row.querySelectorAll("button.preset")].map((btn) => {
        const box = btn.getBoundingClientRect();
        return {
          text: (btn.textContent || "").trim(),
          width: box.width,
          height: box.height,
          left: box.left,
          right: box.right,
          overflow: btn.scrollWidth > btn.clientWidth + 1,
        };
      });
      return { ok: true, buttons, rowWidth: row.getBoundingClientRect().width };
    });
    if (!highLayout.ok) throw new Error(highLayout.reason);
    for (const btn of highLayout.buttons ?? []) {
      if (btn.height < 44) throw new Error(`standby button too short: ${JSON.stringify(btn)}`);
      if (btn.overflow) throw new Error(`standby button clipped: ${JSON.stringify(btn)}`);
      if (btn.left < 0 || btn.right > 390) throw new Error(`standby button offscreen: ${JSON.stringify(btn)}`);
    }
    let highReady = false;
    for (let i = 0; i < 40; i++) {
      const state = (await (await fetch(`${BASE}/api/state`)).json()) as { signal: number; active: boolean };
      if (!state.active && state.signal >= 30 && state.signal <= 60) {
        highReady = true;
        break;
      }
      await sleep(120);
    }
    if (!highReady) throw new Error("high mode did not enter 30-60% for admin screenshot");
    await sleep(200);
    await assertClean(mobile, "admin-high");
    await mobile.screenshot({ path: path.join(ARTIFACTS, "admin-high-standby-390.png") });

    const kidHigh = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
    attach(kidHigh);
    await kidHigh.goto(`${BASE}/`, { waitUntil: "load" });
    await kidHigh.waitForSelector("text=HUMAN WORLD");
    await pauseHumanWorldBlink(kidHigh);
    let kidHighReady = false;
    for (let i = 0; i < 40; i++) {
      const state = (await (await fetch(`${BASE}/api/state`)).json()) as { signal: number; active: boolean };
      if (!state.active && state.signal >= 30 && state.signal <= 60) {
        kidHighReady = true;
        break;
      }
      await sleep(120);
    }
    if (!kidHighReady) throw new Error("high mode did not enter 30-60% for kid screenshot");
    await sleep(250);
    const kidHighText = await kidHigh.locator("body").innerText();
    if (
      kidHighText.includes("High (30") ||
      kidHighText.includes("Extra High") ||
      kidHighText.includes("Closer") ||
      kidHighText.includes("Far (0")
    ) {
      throw new Error("kid screen must not reveal standby teaser mode");
    }
    const highFlash = await kidHigh.locator(".screen-alert-flash").count();
    if (highFlash) throw new Error("high standby must not flash the kids screen");
    const kidPct = await kidHigh.locator(".meter-head strong").innerText();
    const kidPctValue = Number(kidPct.replace("%", ""));
    if (!(kidPctValue >= 30 && kidPctValue <= 60)) {
      throw new Error(`kid high screenshot signal should be 30-60, got ${kidPct}`);
    }
    await kidHigh.waitForSelector("text=Notify Me");
    await assertClean(kidHigh, "kid-high");
    await kidHigh.screenshot({ path: path.join(ARTIFACTS, "kid-high-standby-390.png") });
    await kidHigh.close();

    await mobile.click('button.preset:has-text("Extra High (50–80%)")');
    await mobile.waitForSelector("text=Standby · Extra High (50–80%)");
    await mobile.waitForSelector('button.preset.selected:has-text("Extra High (50–80%)")');
    const extraLayout = await mobile.evaluate(() => {
      const row = document.querySelector(".preset-row.four");
      if (!row) return { ok: false, reason: "missing four-button standby grid" };
      const buttons = [...row.querySelectorAll("button.preset")].map((btn) => {
        const box = btn.getBoundingClientRect();
        return {
          text: (btn.textContent || "").trim(),
          width: box.width,
          height: box.height,
          left: box.left,
          right: box.right,
          top: box.top,
          overflow: btn.scrollWidth > btn.clientWidth + 1,
        };
      });
      const tops = [...new Set(buttons.map((btn) => Math.round(btn.top)))];
      return { ok: true, buttons, tops, rowWidth: row.getBoundingClientRect().width };
    });
    if (!extraLayout.ok) throw new Error(extraLayout.reason);
    if ((extraLayout.buttons ?? []).length !== 4) {
      throw new Error(`expected 4 extra-high standby buttons, got ${(extraLayout.buttons ?? []).length}`);
    }
    if ((extraLayout.tops ?? []).length !== 2) {
      throw new Error(`standby pills should form a 2x2 grid, tops=${JSON.stringify(extraLayout.tops)}`);
    }
    for (const btn of extraLayout.buttons ?? []) {
      if (btn.height < 44) throw new Error(`standby button too short: ${JSON.stringify(btn)}`);
      if (btn.overflow) throw new Error(`standby button clipped: ${JSON.stringify(btn)}`);
      if (btn.left < 0 || btn.right > 390) throw new Error(`standby button offscreen: ${JSON.stringify(btn)}`);
    }
    const adminFlash = await mobile.locator(".screen-alert-flash").count();
    if (adminFlash) throw new Error("admin screen must not use the full-viewport kids flash");
    let extraReady = false;
    for (let i = 0; i < 50; i++) {
      const state = (await (await fetch(`${BASE}/api/state`)).json()) as { signal: number; active: boolean };
      if (!state.active && state.signal >= 50 && state.signal <= 80) {
        extraReady = true;
        break;
      }
      await sleep(120);
    }
    if (!extraReady) throw new Error("extra_high mode did not enter 50-80% for admin screenshot");
    await sleep(200);
    await assertClean(mobile, "admin-extra-high");
    await mobile.screenshot({ path: path.join(ARTIFACTS, "admin-extra-high-standby-390.png") });

    const kidExtra = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
    attach(kidExtra);
    await kidExtra.goto(`${BASE}/`, { waitUntil: "load" });
    await kidExtra.waitForSelector("text=HUMAN WORLD");
    await pauseHumanWorldBlink(kidExtra);
    let kidLowPct = 0;
    let kidExtraLow = false;
    for (let i = 0; i < 90; i++) {
      const state = (await (await fetch(`${BASE}/api/state`)).json()) as { signal: number; active: boolean };
      kidLowPct = Number((await kidExtra.locator(".meter-head strong").innerText()).replace("%", ""));
      if (!state.active && state.signal >= 50 && state.signal <= 64 && kidLowPct >= 50 && kidLowPct <= 64) {
        kidExtraLow = true;
        break;
      }
      await sleep(120);
    }
    if (!kidExtraLow) throw new Error("extra_high did not enter 50-64% for the lower-scale kid screenshot");
    const kidExtraLowText = await kidExtra.locator("body").innerText();
    if (
      kidExtraLowText.includes("Extra High") ||
      kidExtraLowText.includes("High (30") ||
      kidExtraLowText.includes("Closer") ||
      kidExtraLowText.includes("Far (0")
    ) {
      throw new Error("kid screen must not reveal extra_high standby mode");
    }
    const lowFlash = await kidExtra.locator(".screen-alert-flash").count();
    if (lowFlash) throw new Error("kids screen must not flash while extra_high is 50-64%");
    await kidExtra.waitForSelector("text=Notify Me");
    await assertClean(kidExtra, "kid-extra-high-lower");
    await kidExtra.screenshot({ path: path.join(ARTIFACTS, "kid-extra-high-lower-390.png") });

    let kidHighPct = 0;
    let kidExtraHigh = false;
    for (let i = 0; i < 90; i++) {
      const state = (await (await fetch(`${BASE}/api/state`)).json()) as { signal: number; active: boolean };
      kidHighPct = Number((await kidExtra.locator(".meter-head strong").innerText()).replace("%", ""));
      const flashCount = await kidExtra.locator(".screen-alert-flash").count();
      if (!state.active && state.signal >= 65 && state.signal <= 80 && kidHighPct >= 65 && kidHighPct <= 80 && flashCount) {
        kidExtraHigh = true;
        break;
      }
      await sleep(120);
    }
    if (!kidExtraHigh) throw new Error("extra_high did not enter 65-80% for the upper-scale kid screenshot");
    await kidExtra.waitForSelector(".screen-alert-flash");
    await pauseScreenAlertAtPeak(kidExtra);
    const flashPeak = await kidExtra.evaluate(() => {
      const el = document.querySelector(".screen-alert-flash");
      if (!el) return { ok: false, reason: "flash overlay missing" };
      const style = getComputedStyle(el);
      return {
        ok: true,
        opacity: Number(style.opacity),
        position: style.position,
        pointerEvents: style.pointerEvents,
        inset: `${style.top} ${style.right} ${style.bottom} ${style.left}`,
      };
    });
    if (!flashPeak.ok) throw new Error(flashPeak.reason);
    if (flashPeak.position !== "fixed") throw new Error(`flash overlay must be position:fixed, got ${flashPeak.position}`);
    if (flashPeak.pointerEvents !== "none") {
      throw new Error(`flash overlay must ignore pointer events, got ${flashPeak.pointerEvents}`);
    }
    if ((flashPeak.opacity ?? 0) < 0.85) {
      throw new Error(`flash overlay should be near peak opacity, got ${flashPeak.opacity}`);
    }
    await assertClean(kidExtra, "kid-extra-high-flash");
    await kidExtra.screenshot({ path: path.join(ARTIFACTS, "kid-extra-high-flash-390.png") });
    await kidExtra.close();

    await mobile.click('button.preset:has-text("Far (0–19%)")');
    await mobile.waitForSelector("text=Standby · Far (0–19%)");
    await assertClean(mobile, "admin-far-again");
    await mobile.screenshot({ path: path.join(ARTIFACTS, "admin-far-selected-390.png") });
    await mobile.click('button.preset:has-text("North Pole")');
    await mobile.waitForSelector("text=NORTH POLE");
    await mobile.waitForSelector('button.preset.selected:has-text("North Pole")');
    await assertPreviewCentered(mobile);
    await assertClean(mobile, "admin-north-pole-selected");
    await mobile.screenshot({ path: path.join(ARTIFACTS, "admin-north-pole-selected-390.png") });
    await mobile.click('button.preset:has-text("Closer (0–45%)")');
    await mobile.waitForSelector("text=Standby · Closer (0–45%)");
    await mobile.click('button.preset:has-text("Human World")');
    await mobile.waitForSelector("text=HUMAN WORLD");

    const login = await fetch(`${BASE}/api/admin/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: PASSWORD }),
    });
    const cookie = (login.headers.getSetCookie?.()[0] || login.headers.get("set-cookie") || "").split(";")[0];
    const setCookie = login.headers.get("set-cookie") || "";
    if (!setCookie.toLowerCase().includes("httponly") || !setCookie.toLowerCase().includes("samesite=lax")) {
      throw new Error(`cookie flags missing: ${setCookie}`);
    }

    await fetch(`${BASE}/api/admin/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ durationMs: 30_000 }),
    });

    const kid = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
    attach(kid);
    await kid.goto(`${BASE}/`, { waitUntil: "load" });

    for (let i = 0; i < 80; i++) {
      const state = (await (await fetch(`${BASE}/api/state`)).json()) as { signal: number; active: boolean };
      if (state.active && state.signal >= 43 && state.signal <= 55) break;
      await sleep(250);
    }
    await sleep(200);
    await assertClean(kid, "kid-approaching");
    await kid.screenshot({ path: path.join(ARTIFACTS, "en-kid-approaching-390.png") });

    await mobile.reload({ waitUntil: "load" });
    await mobile.waitForSelector("text=ACTIVE RAMP");
    await mobile.waitForSelector("text=Stop");

    for (let i = 0; i < 80; i++) {
      const state = (await (await fetch(`${BASE}/api/state`)).json()) as { signal: number };
      if (state.signal >= 100) break;
      await sleep(250);
    }
    await sleep(300);
    await kid.waitForSelector("text=SANTA IS HERE!");
    await assertClean(kid, "kid-here");
    await kid.screenshot({ path: path.join(ARTIFACTS, "en-kid-here-390.png") });

    const desktop = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
    attach(desktop);
    await desktop.goto(`${BASE}/`, { waitUntil: "load" });
    await sleep(400);
    await desktop.waitForSelector("text=HUMAN WORLD");
    await pauseHumanWorldBlink(desktop);
    await assertClean(desktop, "kid-desktop");
    await desktop.screenshot({ path: path.join(ARTIFACTS, "en-kid-desktop-1280.png") });
    await desktop.screenshot({ path: path.join(ARTIFACTS, "kid-human-world-desktop-1280.png") });

    await fetch(`${BASE}/api/admin/stop`, { method: "POST", headers: { Cookie: cookie } });
    const stopped = (await (await fetch(`${BASE}/api/state`)).json()) as { active: boolean };
    if (stopped.active) throw new Error("stop should clear active ramp");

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
