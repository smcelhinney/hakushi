// Screenshot the OAuth login + consent pages on a phone, then remove the test client.
import { chromium, devices } from "/shot/node_modules/playwright/index.mjs";
import { createHash, randomBytes } from "node:crypto";
const BASE = process.env.BASE; const OWNER = process.env.OWNER_TOKEN;
const reg = await (await fetch(`${BASE}/oauth/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "Claude", redirect_uris: ["https://claude.ai/api/mcp/auth_callback"] }) })).json();
const challenge = createHash("sha256").update(randomBytes(32).toString("base64url")).digest("base64url");
const url = `${BASE}/oauth/authorize?${new URLSearchParams({ response_type: "code", client_id: reg.client_id, redirect_uri: "https://claude.ai/api/mcp/auth_callback", code_challenge: challenge, code_challenge_method: "S256", state: "s" })}`;
const browser = await chromium.launch();
const page = await (await browser.newContext({ ...devices["iPhone 13"] })).newPage();
await page.goto(url);
await page.screenshot({ path: "/out/consent-login.png" });
await page.fill('input[name="token"]', OWNER);
await page.click('button[value="login"]');
await page.waitForSelector('button[value="allow"]');
await page.screenshot({ path: "/out/consent-allow.png" });
await browser.close();
await fetch(`${BASE}/api/settings/mcp/clients/${encodeURIComponent(reg.client_id)}`, { method: "DELETE", headers: { authorization: `Bearer ${OWNER}` } });
console.log("done");
