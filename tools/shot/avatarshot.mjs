import { chromium } from "/shot/node_modules/playwright/index.mjs";
const browser = await chromium.launch();
const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: "dark" })).newPage();
await page.goto((process.env.BASE ?? "http://127.0.0.1:8787") + "/#/inbox");
await page.fill('input[type="password"]', process.env.OWNER_TOKEN); await page.click("button.primary");
await page.waitForSelector(".acct-avatar");
await page.waitForTimeout(1200);
// collapse the second account to show the toggle
await page.locator(".account-head").nth(1).click();
await page.waitForTimeout(300);
await page.screenshot({ path: "/out/avatars.png", clip: { x: 56, y: 0, width: 264, height: 700 } });
console.log("avatars:", await page.evaluate(() => [...document.querySelectorAll(".acct-avatar")].map((a) => (a.querySelector("img") ? "gravatar" : a.textContent)).join(", ")), "| chevrons left:", await page.locator(".account-head .chev").count());
await page.locator(".account-head").nth(1).click(); // restore
await browser.close();
