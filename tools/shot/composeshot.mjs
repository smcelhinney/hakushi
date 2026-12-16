// Composer screenshots (reply on desktop, new message on phone). Never presses Send.
import { chromium, devices } from "/shot/node_modules/playwright/index.mjs";
const BASE = process.env.BASE ?? "http://127.0.0.1:8787";
const browser = await chromium.launch();
async function open(opts) {
  const page = await (await browser.newContext({ colorScheme: "dark", ...opts })).newPage();
  const errors = []; page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(BASE + "/#/inbox");
  await page.fill('input[type="password"]', process.env.OWNER_TOKEN); await page.click("button.primary");
  await page.waitForSelector(".list-pane");
  return { page, errors };
}
{
  const { page, errors } = await open({ viewport: { width: 1440, height: 900 } });
  await page.locator(".nav-item.folder", { hasText: /^Archive/ }).first().click();
  await page.waitForSelector(".row");
  await page.locator(".row:not(.unread)").nth(2).click();
  await page.waitForSelector(".email-frame");
  await page.click('button[aria-label="Reply"]');
  await page.waitForSelector(".composer");
  await page.keyboard.type("Thanks, got it.");
  await page.waitForTimeout(400);
  await page.screenshot({ path: "/out/compose-reply.png" });
  console.log("reply to:", await page.locator(".cmp-field input").first().inputValue(), "| subject:", await page.locator('.cmp-field:has(.cmp-label:text("Subject")) input').inputValue());
  await page.click('button:has-text("Discard")');
  console.log("desktop errors:", errors.length ? errors : "none");
}
{
  const { page, errors } = await open({ ...devices["iPhone 13"] });
  await page.click('button[aria-label="New message"]');
  await page.waitForSelector(".composer");
  await page.keyboard.type("ste");
  await page.waitForTimeout(700);
  await page.screenshot({ path: "/out/compose-phone.png" });
  console.log("suggestions:", await page.locator(".cmp-suggest li").count(), "| phone errors:", errors.length ? errors : "none");
}
await browser.close();
