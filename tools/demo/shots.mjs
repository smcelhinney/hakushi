// Screenshots of the demo server for the README (run by tools/demo/run.sh inside localhost/ui-shot).
import { chromium } from "/shot/node_modules/playwright/index.mjs";
const BASE = process.env.BASE;
const OUT = "/out";
// MODE=light|dark picks the colour scheme; dark shots get a -dark suffix. ONLY=name,name limits which are saved.
const MODE = process.env.MODE === "dark" ? "dark" : "light";
const SUFFIX = MODE === "dark" ? "-dark" : "";
const ONLY = process.env.ONLY ? new Set(process.env.ONLY.split(",")) : null;
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: MODE, deviceScaleFactor: 2 });
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("dialog", (d) => d.dismiss());
const shot = async (name) => {
  if (ONLY && !ONLY.has(name)) return;
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${OUT}/${name}${SUFFIX}.png` });
  console.log("  ", name + SUFFIX);
};

await page.goto(BASE + "/#/today");
await page.fill('input[type="password"]', process.env.OWNER_TOKEN);
await page.click("button.primary");

// 1. Today / Home: wait for the brief and the day's photo.
await page.waitForSelector(".brief-headline", { timeout: 30000 });
await page.waitForFunction(() => !document.querySelector(".brief-body.updating"), null, { timeout: 30000 }).catch(() => {});
await page.waitForTimeout(2500); // background photo fade-in
if (!ONLY || ONLY.has("today")) {
  await page.screenshot({ path: `${OUT}/today${SUFFIX}.jpg`, type: "jpeg", quality: 82 }); // the photo makes a PNG huge
  console.log("   today" + SUFFIX);
}

// 2. Unified inbox with different messages open.
const open = async (subject) => {
  await page.locator(`.row:has-text("${subject}")`).first().click();
  await page.waitForSelector(".reader-subject");
  await page.waitForTimeout(800);
};
await page.evaluate(() => (location.hash = "#/inbox")); // same-document: page.goto would wait for a load event that never comes
await page.waitForSelector(".row", { timeout: 20000 });
await page.click('.toggle').catch(() => {}); // show all mail, not just unread
await page.waitForTimeout(600);
await open("Q1 roadmap review");
await shot("inbox-ai-summary");
await open("Congratulations Alex!");
await shot("inbox-spam");
await open("Issue #142");
await shot("inbox-unsubscribe");
await open("Photos from the hike");
await page.waitForSelector(".attachment-thumb");
await page.waitForFunction(() => [...document.querySelectorAll(".attachment-thumb")].every((i) => i.complete && i.naturalWidth > 0));
await shot("inbox-attachments");

// 3. Settings: every section, and each AI tab.
await page.click('.rail-btn[title="Settings"]');
await page.waitForSelector(".modal");
for (const [tab, name] of [["Accounts", "settings-accounts"], ["Calendars", "settings-calendars"]]) {
  await page.click(`.modal-nav .nav-item:has-text("${tab}")`);
  await shot(name);
}
await page.click('.modal-nav .nav-item:has-text("AI")');
for (const [sub, name] of [["Mail settings", "settings-ai"], ["MCP", "settings-mcp"], ["Log", "settings-mcp-log"]]) {
  await page.click(`button[role="tab"]:has-text("${sub}")`);
  await shot(name);
}
for (const [tab, name] of [["Today", "settings-today"], ["Appearance", "settings-appearance"]]) {
  await page.click(`.modal-nav .nav-item:has-text("${tab}")`);
  await shot(name);
}
await page.keyboard.press("Escape");
await page.locator(".modal-close").click().catch(() => {});

// 4. Calendar: week, month, new event.
await page.evaluate(() => (location.hash = "#/calendar"));
await page.waitForSelector(".ev, .ev-chip", { timeout: 20000 });
await page.locator('.seg button:has-text("Week")').click().catch(() => {});
await shot("calendar-week");
await page.locator('.seg button:has-text("Month")').click();
await page.waitForSelector(".mg-cell");
await shot("calendar-month");
await page.locator('.seg button:has-text("Week")').click();
await page.click("button.new-ev");
await page.waitForSelector(".ev-editor");
await page.fill(".ev-title-input", "Coffee with Sam");
await shot("calendar-new-event");

console.log(errors.length ? `page errors: ${errors.join(" | ")}` : "no page errors");
await browser.close();
