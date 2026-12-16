// Search UI check: "/" opens search, local results appear, then server results merge in.
import { chromium } from "/shot/node_modules/playwright/index.mjs";
const browser = await chromium.launch();
const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "dark" })).newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
await page.goto((process.env.BASE ?? "http://127.0.0.1:8787") + "/#/inbox");
await page.fill('input[type="password"]', process.env.OWNER_TOKEN);
await page.click("button.primary");
await page.waitForSelector(".list-pane");
await page.keyboard.press("/");
await page.keyboard.type("receipt");
await page.waitForSelector(".row", { timeout: 10000 });
const localCount = await page.locator(".row").count();
await page.waitForSelector(".search-status:not(:has(.spinner))", { timeout: 30000 });
await page.waitForTimeout(300);
console.log("local rows:", localCount, "| after server:", await page.locator(".row").count(), "| status:", (await page.locator(".search-status").textContent())?.trim(), "| subtitle:", await page.locator(".pane-subtitle").textContent());
await page.locator(".row").nth(1).click();
await page.waitForSelector(".email-frame", { timeout: 20000 });
await page.waitForTimeout(800);
await page.screenshot({ path: "/out/search.png" });
await page.keyboard.press("Escape"); // closes reader
await page.locator(".search-bar input").press("Escape"); // closes search
console.log("after Esc, title:", await page.locator(".pane-title").textContent(), "| errors:", errors.length ? errors : "none");
await browser.close();
