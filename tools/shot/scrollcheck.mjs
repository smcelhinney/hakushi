// Checks that the sidebar, message list and reader actually scroll (not just clip).
import { chromium, devices } from "/shot/node_modules/playwright/index.mjs";
const BASE = process.env.BASE ?? "http://127.0.0.1:8787";
const browser = await chromium.launch();
for (const [label, opts] of [["desktop", { viewport: { width: 1440, height: 900 } }], ["phone", devices["iPhone 13"]]]) {
  const page = await (await browser.newContext(opts)).newPage();
  await page.goto(BASE);
  await page.fill('input[type="password"]', process.env.OWNER_TOKEN);
  await page.click("button.primary");
  await page.waitForSelector(".list-pane");
  if (label === "phone") await page.click('button[aria-label="Mailboxes"]');
  await page.locator(".nav-item.folder", { hasText: /^Archive/ }).first().click();
  if (label === "phone") await page.waitForTimeout(300);
  await page.waitForSelector(".row", { timeout: 20000 });
  const check = async (sel) =>
    page.evaluate((s) => {
      const el = document.querySelector(s);
      if (!el || getComputedStyle(el).display === "none") return `${s}: hidden`;
      const before = el.scrollTop;
      el.scrollTop = 400;
      const r = `${s}: client ${el.clientHeight} / content ${el.scrollHeight} → scrolled ${el.scrollTop - before}px`;
      el.scrollTop = before;
      return r;
    }, sel);
  console.log(label, "| page height", await page.evaluate(() => document.documentElement.scrollHeight), "| viewport", page.viewportSize().height);
  if (label === "desktop") console.log("  ", await check(".sidebar-wrap"));
  console.log("  ", await check(".list-scroll"));
}
await browser.close();
