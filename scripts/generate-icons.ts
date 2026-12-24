import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";

const OUT = path.resolve("public/icons");

function pageHtml(size: number): string {
  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <style>
      html, body { margin: 0; width: ${size}px; height: ${size}px; background: #120407; }
      svg { display: block; width: ${size}px; height: ${size}px; }
    </style>
  </head>
  <body>
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
      <rect width="64" height="64" fill="#1a060b"/>
      <circle cx="32" cy="32" r="26" fill="#120407"/>
      <circle cx="32" cy="32" r="22" fill="none" stroke="#f4c95d" stroke-width="2.2"/>
      <circle cx="32" cy="32" r="12" fill="none" stroke="#e63946" stroke-width="1.6"/>
      <circle cx="32" cy="32" r="3.2" fill="#ff4d5a"/>
      <path d="M32 32 L50 18" stroke="#f4c95d" stroke-width="2.2" stroke-linecap="round"/>
      <circle cx="50" cy="18" r="1.6" fill="#ffe9a0"/>
    </svg>
  </body>
</html>`;
}

async function render(size: number, file: string) {
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH || "/usr/bin/google-chrome",
    args: ["--no-sandbox", "--disable-gpu"],
  });
  try {
    const page = await browser.newPage({ viewport: { width: size, height: size }, deviceScaleFactor: 1 });
    await page.setContent(pageHtml(size), { waitUntil: "load" });
    await page.screenshot({ path: file, type: "png" });
  } finally {
    await browser.close();
  }
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  await render(192, path.join(OUT, "icon-192.png"));
  await render(512, path.join(OUT, "icon-512.png"));
  await render(180, path.join(OUT, "apple-touch-icon.png"));
  console.log("icons written");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
