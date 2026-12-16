// Captures the reader's loading animation by delaying the message request.
import { chromium } from "/shot/node_modules/playwright/index.mjs";
const browser = await chromium.launch();
const page = await (await browser.newContext({ viewport: { width: 1200, height: 800 }, colorScheme: "dark" })).newPage();
await page.goto(process.env.BASE ?? "http://127.0.0.1:8787");
await page.fill('input[type="password"]', process.env.OWNER_TOKEN);
await page.click("button.primary");
await page.waitForSelector(".list-pane");
await page.locator(".nav-item.folder", { hasText: /^Archive/ }).first().click();
await page.waitForSelector(".row");
await page.route(/\/api\/messages\/\d+$/, async (route) => { await new Promise((r) => setTimeout(r, 4000)); await route.continue(); });
await page.locator(".row:not(.unread)").nth(3).click();
const box = { x: 720, y: 250, width: 360, height: 260 };
for (const [i, ms] of [[1, 150], [2, 600], [3, 450]]) { await page.waitForTimeout(ms); await page.screenshot({ path: `/out/load-${i}.png`, clip: box }); }
await browser.close();
