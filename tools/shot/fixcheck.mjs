import { chromium } from "/shot/node_modules/playwright/index.mjs";
const BASE = process.env.BASE ?? "http://127.0.0.1:8787";
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: "dark" });
const page = await ctx.newPage();
await page.goto(BASE + "/#/calendar");
await page.fill('input[type="password"]', process.env.OWNER_TOKEN); await page.click("button.primary");
await page.waitForSelector(".mini-day.today");
const t = await page.evaluate(() => { const el = document.querySelector(".mini-day.today"); const cs = getComputedStyle(el); return `display=${cs.display} overflow=${cs.overflowY}`; });
console.log("mini today cell:", t);
const mini = await page.locator(".mini").boundingBox();
await page.screenshot({ path: "/out/fix-mini.png", clip: mini });
await page.screenshot({ path: "/out/fix-rail.png", clip: { x: 0, y: 0, width: 56, height: 200 } });
// Images: find an archived email with blocked images, load them, reload, expect auto-load.
await page.goto(BASE + "/#/inbox");
await page.locator(".nav-item.folder", { hasText: /^Archive/ }).first().click();
await page.waitForSelector(".row");
let site = null;
for (let i = 0; i < 8 && !site; i++) {
  await page.locator(".row").nth(i).click();
  await page.waitForSelector(".email-frame");
  await page.waitForTimeout(500);
  if (await page.locator('button:has-text("Load images")').count()) {
    site = (await page.locator(".banner.info .muted").textContent())?.match(/remembers (.+)\./)?.[1];
    await page.click('button:has-text("Load images")');
  }
}
console.log("loaded images for site:", site);
const url = page.url();
await page.reload();
await page.waitForSelector(".email-frame");
await page.waitForTimeout(800);
console.log("after reload: blocked banner shown =", await page.locator('button:has-text("Load images")').count() > 0, "| note:", (await page.locator(".images-note").textContent().catch(() => "(none)"))?.trim());
await page.screenshot({ path: "/out/fix-images.png", clip: { x: 720, y: 0, width: 720, height: 300 } });
if (await page.locator(".images-note button").count()) await page.click(".images-note button"); // clean up: stop
await page.waitForTimeout(500);
const left = await page.evaluate(async () => (await fetch("/api/images/allowed")).json());
console.log("allowlist after cleanup:", JSON.stringify(left), "| url kept:", url === page.url());
await browser.close();
