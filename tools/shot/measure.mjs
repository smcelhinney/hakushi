import { chromium, devices } from "/shot/node_modules/playwright/index.mjs";
const browser = await chromium.launch();
const page = await (await browser.newContext({ ...devices["iPhone 13"] })).newPage();
await page.goto(process.env.BASE); await page.fill('input[type="password"]', process.env.OWNER_TOKEN); await page.click("button.primary");
await page.waitForSelector(".list-pane"); await page.goto(process.env.BASE + "/#/calendar"); await page.waitForSelector(".tg");
console.log(await page.evaluate(() => { const a = document.querySelector(".tg-allday"); const cs = getComputedStyle(a); return `allday minH=${cs.minHeight} pad=${cs.padding} border=${cs.borderBottomWidth} alignContent=${cs.alignContent} rowGap=${cs.rowGap}\n` + [...a.children].map((c) => `${c.className}: h=${c.getBoundingClientRect().height} minH=${getComputedStyle(c).minHeight}`).join("\n"); }));
await browser.close();
