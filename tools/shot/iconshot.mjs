import { chromium } from "/shot/node_modules/playwright/index.mjs";
import { readFileSync } from "node:fs";
const browser = await chromium.launch();
const page = await (await browser.newContext({ viewport: { width: 900, height: 260 }, deviceScaleFactor: 2 })).newPage();
await page.setContent(readFileSync("/s/icons.html", "utf8"));
await page.screenshot({ path: "/out/icons.png" });
await browser.close();
