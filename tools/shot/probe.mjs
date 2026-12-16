import { chromium } from "/shot/node_modules/playwright/index.mjs";
const browser = await chromium.launch();
const page = await (await browser.newContext({ viewport: { width: 1440, height: 1000 } })).newPage();
await page.goto(process.env.BASE ?? "http://127.0.0.1:8787"); await page.fill('input[type="password"]', process.env.OWNER_TOKEN); await page.click("button.primary");
await page.waitForSelector(".today-bg-img.loaded", { timeout: 30000 });
console.log(await page.evaluate(() => [30, 50, 60].map((x) => { const el = document.elementFromPoint(x, 600); return `x=${x}: ${el?.tagName}.${el?.className} w=${el?.getBoundingClientRect().width} left=${el?.getBoundingClientRect().left}`; }).join("\n") + `\nrail: ${JSON.stringify(document.querySelector(".rail").getBoundingClientRect())}\nbg: ${JSON.stringify(document.querySelector(".today-bg").getBoundingClientRect())}\ngrid: ${getComputedStyle(document.querySelector(".app")).gridTemplateColumns}`));
await browser.close();
