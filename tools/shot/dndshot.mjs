// Drag a message from the list onto a folder: other accounts' folders are disabled, valid targets highlighted, drop moves it.
import { chromium } from "/shot/node_modules/playwright/index.mjs";
const BASE = process.env.BASE;
const browser = await chromium.launch();
const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "dark", deviceScaleFactor: 2 })).newPage();
const errors = []; page.on("pageerror", (e) => errors.push(e.message));
await page.goto(BASE + "/#/inbox");
await page.fill('input[type="password"]', process.env.OWNER_TOKEN); await page.click("button.primary");
await page.waitForSelector('.row:has-text("Kitchen quote")', { timeout: 20000 });
const row = page.locator('.row:has-text("Kitchen quote")');
const target = page.locator('.sidebar .nav-item.folder:has-text("Projects")').first();
// Start a real HTML5 drag, hover the target, screenshot mid-drag, then drop.
const dt = await page.evaluateHandle(() => new DataTransfer());
await row.dispatchEvent("dragstart", { dataTransfer: dt });
await page.waitForSelector(".sidebar.dragging");
await target.dispatchEvent("dragover", { dataTransfer: dt });
await page.waitForTimeout(150);
const cls = async (sel) => (await page.locator(sel).first().getAttribute("class")) ?? "";
console.log("mid-drag: Projects =", await cls('.sidebar .nav-item.folder:has-text("Projects")'));
console.log("mid-drag: Inbox (same folder) =", await cls('.sidebar .nav-item.folder:has-text("Inbox")'));
console.log("mid-drag: other account =", ((await page.locator(".sidebar .account").nth(1).getAttribute("class")) ?? ""), "| accounts:", await page.locator(".sidebar .account").count());
await page.screenshot({ path: "/out/dnd-hover.png", clip: { x: 0, y: 0, width: 900, height: 520 } });
await target.dispatchEvent("drop", { dataTransfer: dt });
await row.dispatchEvent("dragend", { dataTransfer: dt }, { timeout: 300 }).catch(() => {}); // row is already gone (optimistic)
await page.waitForSelector('.toast:has-text("Moved to Projects")', { timeout: 5000 });
await page.waitForFunction(() => ![...document.querySelectorAll(".row")].some((r) => r.textContent.includes("Kitchen quote")));
console.log("dropped: toast shown, row gone from inbox; dragging cleared =", !(await page.locator(".sidebar.dragging").count()));
await target.click();
await page.waitForSelector('.row:has-text("Kitchen quote")', { timeout: 15000 });
console.log("Projects folder now lists it | errors:", errors.length ? errors : "none");
await page.screenshot({ path: "/out/dnd-after.png", clip: { x: 0, y: 0, width: 900, height: 520 } });
await browser.close();
