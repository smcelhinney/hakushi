// Make the site's images from docs/screenshots: WebP at 1600px wide (2400px for the hero), via Chromium's canvas encoder.
// Run inside the Playwright image (see site/README.md).
import { chromium } from "/shot/node_modules/playwright/index.mjs";
import fs from "node:fs";
const SRC = "/repo/docs/screenshots", OUT = "/repo/site/public/img";
const jobs = [
  ["today.jpg", 2400], ["today-dark.jpg", 2400],
  ["inbox-ai-summary.png", 1600], ["inbox-ai-summary-dark.png", 1600], ["inbox-spam.png", 1600], ["inbox-unsubscribe.png", 1600],
  ["calendar-week.png", 1600], ["calendar-week-dark.png", 1600], ["calendar-new-event.png", 1600], ["settings-mcp-log.png", 1600],
];
const browser = await chromium.launch();
const page = await browser.newPage();
for (const [file, width] of jobs) {
  const dataUrl = `data:image/${file.endsWith(".jpg") ? "jpeg" : "png"};base64,${fs.readFileSync(`${SRC}/${file}`).toString("base64")}`;
  const webp = await page.evaluate(async ({ dataUrl, width }) => {
    const img = new Image();
    img.src = dataUrl;
    await img.decode();
    const c = document.createElement("canvas");
    c.width = width;
    c.height = Math.round((img.height * width) / img.width);
    const ctx = c.getContext("2d");
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL("image/webp", 0.82);
  }, { dataUrl, width });
  const name = file.replace(/\.(png|jpg)$/, ".webp");
  fs.writeFileSync(`${OUT}/${name}`, Buffer.from(webp.split(",")[1], "base64"));
  console.log(name, Math.round(fs.statSync(`${OUT}/${name}`).size / 1024) + " KB");
}
// Social card: render og.html at 1200x630.
await page.setViewportSize({ width: 1200, height: 630 });
await page.goto("file:///repo/site/scripts/og.html");
await page.waitForTimeout(500);
await page.screenshot({ path: `${OUT}/og.png` });
console.log("og.png", Math.round(fs.statSync(`${OUT}/og.png`).size / 1024) + " KB");
await browser.close();
