// Calendar screenshots (week, month, event detail, settings, phone day view).
import { chromium, devices } from "/shot/node_modules/playwright/index.mjs";
const BASE = process.env.BASE ?? "http://127.0.0.1:8787";
const browser = await chromium.launch();
async function open(ctxOpts) {
  const page = await (await browser.newContext({ colorScheme: "dark", ...ctxOpts })).newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(BASE);
  await page.fill('input[type="password"]', process.env.OWNER_TOKEN);
  await page.click("button.primary");
  await page.waitForSelector(".list-pane");
  return { page, errors };
}
{
  const { page, errors } = await open({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: Number(process.env.DSF ?? 1) });
  await page.click('.rail-btn[title="Calendar"]');
  await page.waitForSelector(".tg");
  await page.waitForTimeout(800);
  await page.screenshot({ path: "/out/cal-week.png" });
  await page.click('.seg button:has-text("Month")');
  await page.waitForSelector(".mg");
  await page.waitForTimeout(400);
  await page.screenshot({ path: "/out/cal-month.png" });
  await page.locator(".mg-ev", { hasText: "Lunch" }).first().click();
  await page.waitForSelector(".ev-detail");
  await page.screenshot({ path: "/out/cal-detail.png" });
  await page.keyboard.press("Escape");
  await page.click(".cal-manage");
  await page.waitForSelector(".cal-account");
  await page.waitForTimeout(300);
  await page.screenshot({ path: "/out/cal-settings.png" });
  console.log("desktop errors:", errors.length ? errors : "none");
}
{
  const { page, errors } = await open({ ...devices["iPhone 13"] });
  await page.click('button[aria-label="Mailboxes"]');
  await page.click('.drawer-links .nav-item:has-text("Calendar")');
  await page.waitForSelector(".tg");
  await page.waitForTimeout(800);
  await page.screenshot({ path: "/out/cal-phone-day.png" });
  console.log("phone errors:", errors.length ? errors : "none");
}
await browser.close();
