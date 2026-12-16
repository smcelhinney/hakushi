import { beforeEach, describe, expect, it } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import { openDb, type DB } from "../src/db.js";
import { createVault } from "../src/crypto.js";
import { createApp } from "../src/app.js";
import type { SyncControl } from "../src/mail/sync-manager.js";

const TOKEN = "o".repeat(40);
const BASE = "http://localhost";
const REDIRECT = "http://localhost:9999/callback";
const noSync: SyncControl = { add() {}, async remove() {}, get: () => undefined, status: () => [], subscribe: () => () => {}, notify() {} };
let db: DB;
let app: ReturnType<typeof createApp>;

const req = (path: string, init: RequestInit = {}) => app.request(path.startsWith("http") ? path : BASE + path, { redirect: "manual", ...init } as RequestInit);
const form = (o: Record<string, string>) => ({ method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(o).toString() });
const pkce = () => {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
};
async function sessionCookie() {
  const r = await req("/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: TOKEN }) });
  return r.headers.get("set-cookie")!.split(";")[0]!;
}
/** Plays the browser: follow /oauth/authorize, approve on the consent page, return the redirect back to the client. */
async function approve(authorizeUrl: string, cookie: string, action: "allow" | "deny" = "allow") {
  const first = await req(authorizeUrl);
  expect(first.status).toBe(302);
  const consent = await req(first.headers.get("location")!, { headers: { cookie } });
  expect(consent.headers.get("x-frame-options")).toBe("DENY");
  const html = await consent.text();
  const requestId = html.match(/name="request" value="([^"]+)"/)![1]!;
  const csrf = html.match(/name="csrf" value="([^"]+)"/)![1]!;
  const done = await req("/oauth/authorize", { ...form({ request: requestId, csrf, action }), headers: { ...form({}).headers, cookie } });
  expect(done.status).toBe(302);
  return new URL(done.headers.get("location")!);
}

beforeEach(() => {
  db = openDb(":memory:");
  app = createApp({ backgroundFetch: null, db, vault: createVault(randomBytes(32)), ownerToken: TOKEN, testImap: async () => ({ ok: true, folders: [] }), sync: noSync });
});

describe("OAuth discovery", () => {
  it("401 on /mcp points to protected resource metadata, which points to the authorization server", async () => {
    const r = await req("/mcp", { method: "POST", body: "{}" });
    expect(r.status).toBe(401);
    expect(r.headers.get("www-authenticate")).toContain(`resource_metadata="${BASE}/.well-known/oauth-protected-resource/mcp"`);
    const prm = await (await req("/.well-known/oauth-protected-resource/mcp")).json();
    expect(prm).toMatchObject({ resource: `${BASE}/mcp`, authorization_servers: [BASE] });
    const as = await (await req("/.well-known/oauth-authorization-server")).json();
    expect(as).toMatchObject({ issuer: BASE, code_challenge_methods_supported: ["S256"], registration_endpoint: `${BASE}/oauth/register` });
  });

  it("uses the forwarded public origin behind Cloudflare", async () => {
    const r = await req("/.well-known/oauth-authorization-server", { headers: { host: "mail.example.com", "x-forwarded-proto": "https" } });
    expect((await r.json()).token_endpoint).toBe("https://mail.example.com/oauth/token");
  });
});

describe("OAuth flow (step by step)", () => {
  async function register() {
    const r = await req("/oauth/register", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "Claude", redirect_uris: [REDIRECT] }) });
    expect(r.status).toBe(201);
    return (await r.json()) as { client_id: string };
  }
  const authorizeUrl = (clientId: string, challenge: string, extra: Record<string, string> = {}) =>
    `/oauth/authorize?${new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: "S256", state: "xyz", resource: `${BASE}/mcp`, ...extra })}`;

  it("rejects bad registrations and bad authorize requests safely", async () => {
    const bad = await req("/oauth/register", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ redirect_uris: ["http://evil.example/cb"] }) });
    expect(bad.status).toBe(400);
    const { client_id } = await register();
    // Unregistered redirect: error page, never a redirect.
    const mismatch = await req(`/oauth/authorize?${new URLSearchParams({ response_type: "code", client_id, redirect_uri: "https://evil.example/cb", code_challenge: "x", code_challenge_method: "S256" })}`);
    expect(mismatch.status).toBe(400);
    // No PKCE: redirected back with an error.
    const noPkce = await req(`/oauth/authorize?${new URLSearchParams({ response_type: "code", client_id, redirect_uri: REDIRECT })}`);
    expect(new URL(noPkce.headers.get("location")!).searchParams.get("error")).toBe("invalid_request");
  });

  it("login on the consent page, allow, exchange with PKCE, use, refresh with rotation, revoke", async () => {
    const { client_id } = await register();
    const { verifier, challenge } = pkce();

    // Not signed in: the consent page asks for the owner token first.
    const first = await req(authorizeUrl(client_id, challenge));
    const loginPage = await (await req(first.headers.get("location")!)).text();
    expect(loginPage).toContain("Sign in to connect Claude");
    const requestId = loginPage.match(/name="request" value="([^"]+)"/)![1]!;
    const wrong = await req("/oauth/authorize", form({ request: requestId, action: "login", token: "nope" }));
    expect(await wrong.text()).toContain("doesn&#39;t match"); // HTML-escaped
    const login = await req("/oauth/authorize", form({ request: requestId, action: "login", token: TOKEN }));
    expect(login.status).toBe(302);
    const cookie = login.headers.get("set-cookie")!.split(";")[0]!;

    const back = await approve(authorizeUrl(client_id, challenge), cookie);
    expect(back.origin + back.pathname).toBe(REDIRECT);
    expect(back.searchParams.get("state")).toBe("xyz");
    expect(back.searchParams.get("iss")).toBe(BASE);
    const code = back.searchParams.get("code")!;

    const tokenReq = (o: Record<string, string>) => req("/oauth/token", form({ client_id, ...o }));
    expect((await tokenReq({ grant_type: "authorization_code", code, redirect_uri: REDIRECT, code_verifier: "x".repeat(43) })).status).toBe(400); // wrong verifier
    const back2 = await approve(authorizeUrl(client_id, challenge), cookie);
    const code2 = back2.searchParams.get("code")!;
    const ok = await tokenReq({ grant_type: "authorization_code", code: code2, redirect_uri: REDIRECT, code_verifier: verifier });
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toBe("no-store");
    const t1 = (await ok.json()) as { access_token: string; refresh_token: string; expires_in: number };
    expect(t1.expires_in).toBe(3600);
    expect((await tokenReq({ grant_type: "authorization_code", code: code2, redirect_uri: REDIRECT, code_verifier: verifier })).status).toBe(400); // single use
    expect(JSON.stringify(db.prepare("SELECT * FROM oauth_tokens").all())).not.toContain(t1.access_token); // stored hashed

    const mcp = (tok: string) =>
      req("/mcp", { method: "POST", headers: { authorization: `Bearer ${tok}`, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
    expect((await mcp(t1.access_token)).status).toBe(200);

    const r = await tokenReq({ grant_type: "refresh_token", refresh_token: t1.refresh_token });
    const t2 = (await r.json()) as { access_token: string; refresh_token: string };
    expect(t2.refresh_token).not.toBe(t1.refresh_token);
    // Reusing the old refresh token = theft signal: everything for this client is revoked.
    expect((await tokenReq({ grant_type: "refresh_token", refresh_token: t1.refresh_token })).status).toBe(400);
    expect((await mcp(t2.access_token)).status).toBe(401);

    // Fresh grant, then revoke the client from Settings.
    const back3 = await approve(authorizeUrl(client_id, challenge), cookie);
    const t3 = (await (await tokenReq({ grant_type: "authorization_code", code: back3.searchParams.get("code")!, redirect_uri: REDIRECT, code_verifier: verifier })).json()) as { access_token: string };
    expect((await mcp(t3.access_token)).status).toBe(200);
    const list = await (await req("/api/settings/mcp", { headers: { authorization: `Bearer ${TOKEN}` } })).json();
    expect(list.clients).toMatchObject([{ clientId: client_id, name: "Claude", connected: true }]);
    await req(`/api/settings/mcp/clients/${client_id}`, { method: "DELETE", headers: { authorization: `Bearer ${TOKEN}` } });
    expect((await mcp(t3.access_token)).status).toBe(401);
  });

  it("deny sends access_denied back to the client", async () => {
    const { client_id } = await register();
    const back = await approve(authorizeUrl(client_id, pkce().challenge), await sessionCookie(), "deny");
    expect(back.searchParams.get("error")).toBe("access_denied");
    expect(back.searchParams.get("code")).toBeNull();
  });
});

describe("OAuth with the official MCP SDK client", () => {
  it("discovers, registers, authorizes and connects", async () => {
    let authUrl: URL | undefined;
    const store: { info?: unknown; tokens?: unknown; verifier?: string } = {};
    const provider: OAuthClientProvider = {
      get redirectUrl() { return REDIRECT; },
      get clientMetadata() { return { client_name: "SDK test client", redirect_uris: [REDIRECT], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" }; },
      clientInformation: () => store.info as never,
      saveClientInformation: (i) => void (store.info = i),
      tokens: () => store.tokens as never,
      saveTokens: (t) => void (store.tokens = t),
      redirectToAuthorization: (u) => void (authUrl = u),
      saveCodeVerifier: (v) => void (store.verifier = v),
      codeVerifier: () => store.verifier!,
    };
    const fetchFn = (url: string | URL, init?: RequestInit) => app.request(String(url), init) as Promise<Response>;
    const transport1 = new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), { authProvider: provider, fetch: fetchFn });
    await expect(new Client({ name: "t", version: "1" }).connect(transport1)).rejects.toThrow(); // needs authorization
    expect(authUrl?.pathname).toBe("/oauth/authorize");

    const back = await approve(authUrl!.toString(), await sessionCookie());
    await transport1.finishAuth(back.searchParams.get("code")!);

    const client = new Client({ name: "t", version: "1" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), { authProvider: provider, fetch: fetchFn }));
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toContain("list_unread");
    await client.close();
    const log = db.prepare("SELECT client FROM mcp_log").all() as Array<{ client: string }>;
    expect(log.length === 0 || log.every((l) => l.client.startsWith("oauth:"))).toBe(true);
  });
});
