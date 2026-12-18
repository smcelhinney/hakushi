// End-to-end test: launches the real app against a real Hakushi server and walks through onboarding.
//   SERVER=http://127.0.0.1:18791 OWNER_TOKEN=... node test/e2e.mjs   (needs a display; test/run-e2e.sh provides one)
import { _electron as electron } from "playwright-core";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import assert from "node:assert/strict";

const SERVER = process.env.SERVER ?? "http://127.0.0.1:18791";
const TOKEN = process.env.OWNER_TOKEN;
assert.ok(TOKEN, "set OWNER_TOKEN");
const userData = mkdtempSync(join(tmpdir(), "hakushi-e2e-"));
const executablePath = createRequire(import.meta.url)("electron");
const launch = () => electron.launch({ executablePath, args: ["dist/main.js", "--no-sandbox"], env: { ...process.env, HAKUSHI_USER_DATA: userData } });
const step = (s) => console.log(`· ${s}`);

let app = await launch();
try {
  step("first run shows onboarding");
  const onboard = await app.firstWindow();
  await onboard.waitForSelector("#server");
  assert.equal(await onboard.title(), "Connect to Hakushi");
  assert.equal(await onboard.evaluate(() => typeof window.require), "undefined", "no Node in the renderer");

  step("plain http to an internet host is refused");
  await onboard.fill("#server", "http://mail.example.com");
  await onboard.fill("#key", "x");
  await onboard.click("#connect");
  await onboard.waitForSelector("#error:not([hidden])");
  assert.match(await onboard.textContent("#error"), /https:\/\//);

  step("a wrong key is refused");
  await onboard.fill("#server", SERVER.replace(/^http:\/\//, ""));
  await onboard.fill("#key", "not-the-key");
  await onboard.click("#connect");
  await onboard.waitForFunction(() => /accept/.test(document.querySelector("#error")?.textContent ?? ""), null, { timeout: 15000 });
  assert.equal(await onboard.getAttribute("#key", "aria-invalid"), "true");

  step("the right key opens the server, already signed in");
  const mainP = app.waitForEvent("window");
  await onboard.fill("#key", TOKEN);
  await onboard.click("#connect");
  const main = await mainP;
  await main.waitForLoadState("domcontentloaded");
  assert.ok(main.url().startsWith(SERVER), `main window on the server (${main.url()})`);
  await main.waitForSelector(".sidebar, .rail, nav", { timeout: 15000 });
  assert.equal(await main.locator('input[placeholder="Owner token"]').count(), 0, "web login screen not shown");
  assert.equal(await main.evaluate(async () => (await fetch("/api/inbox?limit=1")).status), 200);
  assert.equal(await main.evaluate(() => typeof window.require + typeof window.hakushi), "undefinedundefined", "server page has no bridge");

  step("the key isn't stored in plain text");
  const saved = readFileSync(join(userData, "settings.json"), "utf8");
  assert.ok(!saved.includes(TOKEN), "settings.json must not contain the key");
  assert.equal(JSON.parse(saved).server, SERVER);

  step("pop-ups don't open app windows");
  await main.evaluate(() => window.open("https://example.org/", "_blank"));
  await main.waitForTimeout(500);
  assert.equal(app.windows().length, 1);

  step("navigating away from the server is blocked");
  await main.evaluate(() => (location.href = "https://example.org/")).catch(() => {});
  await main.waitForTimeout(800);
  assert.ok(main.url().startsWith(SERVER), `still on the server (${main.url()})`);

  step("a lost session signs back in by itself");
  await app.evaluate(async ({ session }) => session.fromPartition("persist:hakushi").clearStorageData({ storages: ["cookies"] }));
  await main.evaluate(() => fetch("/api/inbox?limit=1").then((r) => r.status)).then((s) => assert.equal(s, 401));
  await main.waitForTimeout(2500);
  await main.waitForLoadState("domcontentloaded");
  assert.equal(await main.evaluate(async () => (await fetch("/api/inbox?limit=1")).status), 200, "signed back in");
  await app.close();

  app = await launch();
  const keychain = await app.evaluate(({ safeStorage }) => safeStorage.isAsyncEncryptionAvailable());
  const again = await app.firstWindow();
  await again.waitForLoadState("domcontentloaded");
  if (keychain) {
    step("next launch goes straight to the server");
    assert.ok(again.url().startsWith(SERVER), `reopened on the server (${again.url()})`);
  } else {
    step("no keychain here: next launch asks for the key again, address kept");
    await again.waitForSelector("#server");
    await again.waitForFunction((s) => document.querySelector("#server").value === s, SERVER);
    assert.match(await again.textContent("#keyhint"), /no keychain/);
    const mainP2 = app.waitForEvent("window");
    await again.fill("#key", TOKEN);
    await again.click("#connect");
    await (await mainP2).waitForLoadState("domcontentloaded");
  }

  step("sign out returns to onboarding with the address kept");
  const onboardP = app.waitForEvent("window");
  await app.evaluate(({ dialog }) => {
    dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false });
  });
  await app.evaluate(({ Menu }) => {
    const find = (items) => items.flatMap((i) => [i, ...(i.submenu ? find(i.submenu.items) : [])]);
    find(Menu.getApplicationMenu().items).find((i) => i.label === "Sign Out").click();
  });
  const back = await onboardP;
  await back.waitForSelector("#server");
  await back.waitForFunction((s) => document.querySelector("#server").value === s, SERVER);
  assert.ok(!JSON.parse(readFileSync(join(userData, "settings.json"), "utf8")).key, "key removed");
  console.log("✓ all desktop checks passed");
} finally {
  await app.close().catch(() => {});
}
