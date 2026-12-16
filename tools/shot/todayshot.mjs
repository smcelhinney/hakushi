// Today screen screenshots (desktop + phone). Waits for the brief to be written.
import { chromium, devices } from "/shot/node_modules/playwright/index.mjs";
const BASE = process.env.BASE ?? "http://127.0.0.1:8787";
const browser = await chromium.launch();
for (const [name, opts] of [["today-desktop", { viewport: { width: 1440, height: 1000 }, deviceScaleFactor: Number(process.env.DSF ?? 1) }], ["today-phone", devices["iPhone 13"]]]) {
  const page = await (await browser.newContext({ colorScheme: "dark", ...opts })).newPage();
  const errors = [];
  if (process.env.BG_ID) await page.route(/\/api\/today\/background/, (r) => r.fulfill({ json: { background: { date: "x", provider: "picsum", url: `https://picsum.photos/id/${process.env.BG_ID}/2400/1350`, color: null, author: "Test", authorUrl: null, photoUrl: "https://unsplash.com" } } }));
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(BASE);
  await page.fill('input[type="password"]', process.env.OWNER_TOKEN);
  await page.click("button.primary");
  await page.waitForSelector(".home-screen");
  await page.waitForFunction(() => document.querySelector(".brief-headline") || document.querySelector(".brief .muted.small"), null, { timeout: 90000 });
  await page.waitForSelector(".today-bg-img.loaded", { timeout: 30000 }).catch(() => console.log("(background did not load)"));
  await page.waitForTimeout(1200);
  await page.screenshot({ path: `/out/${name}${process.env.BG_ID ? "-bright" : ""}.png`, fullPage: false });
  if (name === "today-phone") { await page.locator(".photo-credit").scrollIntoViewIfNeeded().catch(() => {}); await page.screenshot({ path: `/out/${name}-end.png` }); }
  console.log(name, "scrim:", await page.evaluate(() => getComputedStyle(document.querySelector(".today-bg")).getPropertyValue("--scrim")), "| bg:", await page.locator(".photo-credit").textContent().catch(() => "(none)"), "|", "errors:", errors.length ? errors : "none", "| brief:", await page.locator(".brief-headline").textContent().catch(() => "(none)"));
}
await browser.close();
