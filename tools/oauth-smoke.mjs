// Live OAuth check with the official MCP SDK client: node tools/oauth-smoke.mjs <base> <owner token>
// Plays the browser (signs in with the owner token, clicks Allow), connects, lists tools, then disconnects the test client.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
const [base, owner] = process.argv.slice(2);
const REDIRECT = "http://localhost:9999/callback";
let authUrl; const store = {};
const provider = {
  get redirectUrl() { return REDIRECT; },
  get clientMetadata() { return { client_name: "oauth-smoke (delete me)", redirect_uris: [REDIRECT], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" }; },
  clientInformation: () => store.info, saveClientInformation: (i) => (store.info = i),
  tokens: () => store.tokens, saveTokens: (t) => (store.tokens = t),
  redirectToAuthorization: (u) => (authUrl = u), saveCodeVerifier: (v) => (store.v = v), codeVerifier: () => store.v,
};
const t1 = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { authProvider: provider });
await new Client({ name: "smoke", version: "1" }).connect(t1).catch(() => {});
console.log("1. discovery + registration → authorize URL:", authUrl ? `${authUrl.origin}${authUrl.pathname}` : "MISSING");
const go = (u, init = {}) => fetch(new URL(u, base), { redirect: "manual", ...init });
const formPost = (body, cookie) => go("/oauth/authorize", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", ...(cookie ? { cookie } : {}) }, body: new URLSearchParams(body) });
const consentUrl = (await go(authUrl)).headers.get("location");
const requestId = new URL(consentUrl, base).searchParams.get("request");
const login = await formPost({ request: requestId, action: "login", token: owner });
const setCookie = login.headers.get("set-cookie") ?? "";
const cookie = setCookie.split(";")[0];
console.log("2. consent-page login:", login.status, "| cookie flags:", setCookie.split(";").slice(1).map((s) => s.trim()).filter((s) => !s.startsWith("Max-Age") && !s.startsWith("Path")).join(" "));
const html = await (await go(consentUrl, { headers: { cookie } })).text();
const csrf = html.match(/name="csrf" value="([^"]+)"/)?.[1];
const done = await formPost({ request: requestId, csrf, action: "allow" }, cookie);
const back = new URL(done.headers.get("location"));
console.log("3. approved → redirect:", back.origin + back.pathname, "| code:", back.searchParams.has("code"), "| iss:", back.searchParams.get("iss"));
await t1.finishAuth(back.searchParams.get("code"));
console.log("4. token exchange: access", !!store.tokens?.access_token, "| refresh", !!store.tokens?.refresh_token, "| expires_in", store.tokens?.expires_in);
const client = new Client({ name: "smoke", version: "1" });
await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { authProvider: provider }));
const tools = (await client.listTools()).tools.map((t) => t.name);
const ev = JSON.parse((await client.callTool({ name: "list_events", arguments: {} })).content[0].text);
console.log("5. MCP over OAuth:", tools.length, "tools | list_events:", ev.count, "events this week");
await client.close();
const r = await fetch(`${base}/api/settings/mcp/clients/${encodeURIComponent(store.info.client_id)}`, { method: "DELETE", headers: { authorization: `Bearer ${owner}` } });
console.log("6. test client disconnected:", r.status, "| remaining apps:", (await r.json()).clients.length);
