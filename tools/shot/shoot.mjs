// Screenshots of the running UI. Opens only already-read messages, so it never changes mailbox state.
// podman run --rm --network host -e OWNER_TOKEN -v OUT:/out:Z -v ./tools/shot:/s:Z localhost/ui-shot node /s/shoot.mjs
import { chromium, devices } from "/shot/node_modules/playwright/index.mjs";
const BASE = process.env.BASE ?? "http://127.0.0.1:8787";
const out = (n) => `/out/${n}.png`;
const browser = await chromium.launch();

async function session(ctxOpts) {
  const ctx = await browser.newContext({ colorScheme: "dark", ...ctxOpts });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.goto(BASE);
  await page.fill('input[type="password"]', process.env.OWNER_TOKEN);
  await page.click("button.primary");
  await page.waitForSelector(".list-pane");
  return { ctx, page, errors };
}

// Desktop
{
  const { ctx, page, errors } = await session({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: Number(process.env.DSF ?? 1) });
  await page.waitForTimeout(800);
  await page.screenshot({ path: out("1-inbox") });
  // Expand nothing; open the Spacemail Archive folder (all read)
  const archive = page.locator(".nav-item.folder", { hasText: /^Archive/ }).first();
  await archive.click();
  await page.waitForSelector(".row", { timeout: 20000 });
  await page.waitForTimeout(1500);
  await page.screenshot({ path: out("2-folder") });
  const firstRead = page.locator(".row:not(.unread)").first();
  await firstRead.click();
  await page.waitForSelector(".email-frame", { timeout: 20000 });
  await page.waitForTimeout(1500);
  await page.screenshot({ path: out("3-reader") });
  await page.locator(".row:not(.unread)").first().hover();
  await page.waitForTimeout(200);
  await page.screenshot({ path: out("3b-hover"), clip: { x: 56, y: 0, width: 760, height: 360 } });
  await page.click('.rail-btn[title="Settings"]');
  await page.waitForSelector(".modal");
  await page.waitForTimeout(400);
  await page.screenshot({ path: out("4-settings") });
  await page.click('.modal-nav .nav-item:has-text("AI")');
  await page.waitForSelector(".ai-settings");
  await page.waitForTimeout(300);
  await page.screenshot({ path: out("4b-ai-settings") });
  console.log("desktop errors:", errors.length ? errors : "none");
  await ctx.close();
}
// Phone
{
  const { ctx, page, errors } = await session({ ...devices["iPhone 13"] });
  await page.waitForTimeout(800);
  await page.screenshot({ path: out("5-phone-inbox") });
  await page.click('button[aria-label="Mailboxes"]');
  await page.waitForTimeout(400);
  await page.screenshot({ path: out("6-phone-drawer") });
  await page.locator(".nav-item.folder", { hasText: /^Archive/ }).first().click();
  await page.waitForSelector(".row", { timeout: 20000 });
  await page.waitForTimeout(800);
  await page.screenshot({ path: out("7-phone-folder") });
  await page.locator(".row:not(.unread)").first().click();
  await page.waitForSelector(".email-frame");
  await page.waitForTimeout(1500);
  await page.screenshot({ path: out("8-phone-reader") });
  console.log("phone errors:", errors.length ? errors : "none");
  await ctx.close();
}
await browser.close();
