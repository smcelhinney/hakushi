// Real mouse drag (native HTML5 DnD in Chromium), not synthetic events.
import * as pw from "/shot/node_modules/playwright/index.mjs";
const engine = pw[process.env.ENGINE ?? "chromium"];
const BASE = process.env.BASE;
const browser = await engine.launch();
const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "dark" })).newPage();
const errors = []; page.on("pageerror", (e) => errors.push(e.message));
const moves = []; page.on("request", (r) => r.url().includes("/move") && moves.push(r.url()));
await page.goto(BASE + "/#/inbox");
await page.fill('input[type="password"]', process.env.OWNER_TOKEN); await page.click("button.primary");
await page.waitForSelector('.row:has-text("Kitchen quote")', { timeout: 20000 });
const row = page.locator('.row:has-text("Kitchen quote")').first();
const rb = await row.boundingBox();
await page.mouse.move(rb.x + 150, rb.y + 20);
await page.mouse.down();
await page.mouse.move(rb.x + 140, rb.y + 25, { steps: 5 });
await page.waitForTimeout(200);
console.log("dragging class after start:", await page.locator(".sidebar.dragging").count());
const target = page.locator('.sidebar .nav-item.folder:has-text("Projects")').first();
const tb = await target.boundingBox().catch(() => null);
console.log("target box:", tb && Math.round(tb.y));
if (tb) { await page.mouse.move(tb.x + 60, tb.y + tb.height / 2, { steps: 15 }); await page.waitForTimeout(200); console.log("target class:", await target.getAttribute("class")); }
await page.mouse.up();
await page.waitForTimeout(1500);
console.log("move requests:", moves.length, "| toast:", await page.locator(".toast").first().textContent().catch(() => "none"), "| errors:", errors);
await browser.close();
