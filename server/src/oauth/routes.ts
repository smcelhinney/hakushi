import { Hono, type Context } from "hono";
import { getCookie } from "hono/cookie";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { SESSION_COOKIE, sessionValue, startSession, tokenMatches } from "../auth.js";
import { OAuthError, type OAuthStore } from "./store.js";

/** Public origin as the client sees it (Cloudflare sets X-Forwarded-Proto; Host is the public name). */
export function baseUrl(c: Context): string {
  const url = new URL(c.req.url);
  const proto = c.req.header("x-forwarded-proto") ?? url.protocol.replace(":", "");
  const host = c.req.header("x-forwarded-host") ?? c.req.header("host") ?? url.host;
  return `${proto}://${host}`;
}
export const resourceUrl = (c: Context) => `${baseUrl(c)}/mcp`;
export const resourceMetadataUrl = (c: Context) => `${baseUrl(c)}/.well-known/oauth-protected-resource/mcp`;

type Pending = { clientId: string; clientName: string | null; redirectUri: string; state: string | null; codeChallenge: string; scope: string | null; resource: string | null; expires: number };

const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "Authorization, Content-Type, MCP-Protocol-Version", "Access-Control-Allow-Methods": "GET, POST, OPTIONS" };
const NO_STORE = { "Cache-Control": "no-store", Pragma: "no-cache" };
const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);

export function oauthRoutes(deps: { store: OAuthStore; ownerToken: string }) {
  const { store, ownerToken } = deps;
  const app = new Hono();
  const pending = new Map<string, Pending>();
  const session = sessionValue(ownerToken);
  const csrfFor = (requestId: string) => createHmac("sha256", session).update(`consent:${requestId}`).digest("base64url");
  const loggedIn = (c: Context) => tokenMatches(getCookie(c, SESSION_COOKIE), session);
  setInterval(() => {
    const t = Date.now();
    for (const [k, v] of pending) if (v.expires < t) pending.delete(k);
    store.sweep();
  }, 10 * 60_000).unref();

  app.options("/.well-known/*", (c) => c.body(null, 204, CORS));
  app.options("/oauth/*", (c) => c.body(null, 204, CORS));

  // RFC 9728: protected resource metadata (both the root and the /mcp path-suffixed location).
  const prm = (c: Context) =>
    c.json(
      { resource: resourceUrl(c), authorization_servers: [baseUrl(c)], bearer_methods_supported: ["header"], scopes_supported: ["mcp"], resource_name: "Unified Inbox" },
      200,
      CORS,
    );
  app.get("/.well-known/oauth-protected-resource", prm);
  app.get("/.well-known/oauth-protected-resource/mcp", prm);

  // RFC 8414: authorization server metadata.
  app.get("/.well-known/oauth-authorization-server", (c) => {
    const b = baseUrl(c);
    return c.json(
      {
        issuer: b,
        authorization_endpoint: `${b}/oauth/authorize`,
        token_endpoint: `${b}/oauth/token`,
        registration_endpoint: `${b}/oauth/register`,
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
        scopes_supported: ["mcp"],
        authorization_response_iss_parameter_supported: true,
      },
      200,
      CORS,
    );
  });

  // RFC 7591: dynamic client registration (open, like all MCP servers; access still needs your consent).
  app.post("/oauth/register", async (c) => {
    const meta = (await c.req.json().catch(() => null)) as { redirect_uris?: string[]; client_name?: string; token_endpoint_auth_method?: string } | null;
    try {
      if (!meta) throw new OAuthError("invalid_client_metadata", "JSON body required");
      const r = store.registerClient({ redirect_uris: meta.redirect_uris ?? [], client_name: meta.client_name, token_endpoint_auth_method: meta.token_endpoint_auth_method });
      return c.json(
        {
          client_id: r.clientId,
          ...(r.secret ? { client_secret: r.secret, client_secret_expires_at: 0 } : {}),
          client_id_issued_at: Math.floor(Date.now() / 1000),
          client_name: r.name ?? undefined,
          redirect_uris: meta.redirect_uris,
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          token_endpoint_auth_method: r.authMethod,
          scope: "mcp",
        },
        201,
        { ...CORS, ...NO_STORE },
      );
    } catch (err) {
      const e = err as OAuthError;
      return c.json({ error: e.code ?? "invalid_client_metadata", error_description: e.message }, 400, CORS);
    }
  });

  // Authorization endpoint: validate, then show the consent page (with a login form if needed).
  app.get("/oauth/authorize", (c) => {
    const reqId = c.req.query("request");
    if (reqId) {
      const p = pending.get(reqId);
      return p ? consentPage(c, reqId, p) : errorPage(c, "This sign-in request expired. Start again from the app you were connecting.");
    }
    const q = c.req.query();
    const client = q.client_id ? store.client(q.client_id) : null;
    if (!client) return errorPage(c, "Unknown app (client_id). Try connecting again from the app.");
    if (!q.redirect_uri || !client.redirect_uris.includes(q.redirect_uri)) return errorPage(c, "The app's redirect address doesn't match what it registered.");
    const back = (err: string, desc: string) => {
      const u = new URL(q.redirect_uri!);
      u.searchParams.set("error", err);
      u.searchParams.set("error_description", desc);
      if (q.state) u.searchParams.set("state", q.state);
      return c.redirect(u.toString(), 302);
    };
    if (q.response_type !== "code") return back("unsupported_response_type", "only response_type=code");
    if (!q.code_challenge || q.code_challenge_method !== "S256") return back("invalid_request", "PKCE with S256 is required");
    if (q.resource && q.resource.replace(/\/$/, "") !== resourceUrl(c)) return back("invalid_target", "unknown resource");
    if (q.scope && !q.scope.split(" ").every((s) => s === "mcp")) return back("invalid_scope", "only the 'mcp' scope exists");
    const id = randomBytes(18).toString("base64url");
    pending.set(id, {
      clientId: client.client_id, clientName: client.name, redirectUri: q.redirect_uri, state: q.state ?? null,
      codeChallenge: q.code_challenge, scope: q.scope ?? "mcp", resource: q.resource ?? resourceUrl(c), expires: Date.now() + 10 * 60_000,
    });
    return c.redirect(`/oauth/authorize?request=${id}`, 302);
  });

  app.post("/oauth/authorize", async (c) => {
    const f = await c.req.parseBody();
    const reqId = String(f.request ?? "");
    const p = pending.get(reqId);
    if (!p || p.expires < Date.now()) return errorPage(c, "This sign-in request expired. Start again from the app you were connecting.");
    if (f.action === "login") {
      if (!tokenMatches(String(f.token ?? "").trim(), ownerToken)) {
        await new Promise((r) => setTimeout(r, 750));
        return consentPage(c, reqId, p, "That token doesn't match.");
      }
      startSession(c, ownerToken);
      return c.redirect(`/oauth/authorize?request=${reqId}`, 302);
    }
    if (!loggedIn(c)) return consentPage(c, reqId, p, "Please sign in first.");
    const csrf = String(f.csrf ?? "");
    const expected = csrfFor(reqId);
    if (csrf.length !== expected.length || !timingSafeEqual(Buffer.from(csrf), Buffer.from(expected))) return errorPage(c, "Security check failed. Start again from the app.");
    pending.delete(reqId);
    const u = new URL(p.redirectUri);
    if (f.action === "allow") {
      u.searchParams.set("code", store.issueCode({ clientId: p.clientId, redirectUri: p.redirectUri, codeChallenge: p.codeChallenge, scope: p.scope, resource: p.resource }));
    } else {
      u.searchParams.set("error", "access_denied");
    }
    if (p.state) u.searchParams.set("state", p.state);
    u.searchParams.set("iss", baseUrl(c)); // RFC 9207
    return c.redirect(u.toString(), 302);
  });

  // Token endpoint: authorization_code (with PKCE) and refresh_token.
  app.post("/oauth/token", async (c) => {
    const ct = c.req.header("content-type") ?? "";
    const body: Record<string, string> = ct.includes("application/json")
      ? ((await c.req.json().catch(() => ({}))) as Record<string, string>)
      : (Object.fromEntries(Object.entries(await c.req.parseBody()).map(([k, v]) => [k, String(v)])) as Record<string, string>);
    let clientId = body.client_id;
    let secret = body.client_secret;
    const basic = c.req.header("authorization");
    if (basic?.startsWith("Basic ")) {
      const [id, sec] = Buffer.from(basic.slice(6), "base64").toString().split(":");
      clientId = decodeURIComponent(id ?? "");
      secret = decodeURIComponent(sec ?? "");
    }
    try {
      if (!clientId) throw new OAuthError("invalid_client", "client_id required", 401);
      store.authenticateClient(clientId, secret);
      let tokens;
      if (body.grant_type === "authorization_code") {
        if (!body.code || !body.redirect_uri || !body.code_verifier) throw new OAuthError("invalid_request", "code, redirect_uri and code_verifier are required");
        tokens = store.redeemCode(body.code, clientId, body.redirect_uri, body.code_verifier);
      } else if (body.grant_type === "refresh_token") {
        if (!body.refresh_token) throw new OAuthError("invalid_request", "refresh_token required");
        tokens = store.refresh(body.refresh_token, clientId);
      } else {
        throw new OAuthError("unsupported_grant_type", "use authorization_code or refresh_token");
      }
      return c.json(tokens, 200, { ...CORS, ...NO_STORE });
    } catch (err) {
      const e = err as OAuthError;
      return c.json({ error: e.code ?? "server_error", error_description: e.message }, (e.status ?? 400) as 400, { ...CORS, ...NO_STORE });
    }
  });

  // ---------- pages ----------
  function page(c: Context, body: string, status = 200) {
    return c.html(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Unified Inbox · Connect</title><style>${CSS}</style></head><body><main class="card">${body}</main></body></html>`,
      status as 200,
      { "X-Frame-Options": "DENY", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'", "Referrer-Policy": "no-referrer", ...NO_STORE },
    );
  }
  function errorPage(c: Context, msg: string) {
    return page(c, `<div class="logo">✉</div><h1>Can't connect</h1><p class="muted">${esc(msg)}</p>`, 400);
  }
  function consentPage(c: Context, reqId: string, p: Pending, error?: string) {
    const name = esc(p.clientName || "An app");
    const host = esc(new URL(p.redirectUri).host);
    if (!loggedIn(c)) {
      return page(
        c,
        `<div class="logo">✉</div><h1>Sign in to connect ${name}</h1>
<p class="muted">Paste your owner token (OWNER_TOKEN in .env) to continue.</p>
${error ? `<p class="err">${esc(error)}</p>` : ""}
<form method="post" action="/oauth/authorize"><input type="hidden" name="request" value="${reqId}">
<input type="password" name="token" placeholder="Owner token" autocomplete="current-password" autofocus required>
<button name="action" value="login" class="primary">Sign in</button></form>`,
      );
    }
    return page(
      c,
      `<div class="logo">✉</div><h1>Allow ${name} to use your Unified Inbox?</h1>
<p class="muted">Requested by <strong>${host}</strong></p>
<ul><li>List, search and read mail in all your accounts</li><li>Read your calendars</li><li>Mark read and archive, only if write tools are on in Settings → MCP</li></ul>
<p class="muted small">You can disconnect it any time in Settings → MCP.</p>
${error ? `<p class="err">${esc(error)}</p>` : ""}
<form method="post" action="/oauth/authorize" class="row"><input type="hidden" name="request" value="${reqId}"><input type="hidden" name="csrf" value="${csrfFor(reqId)}">
<button name="action" value="deny">Deny</button><button name="action" value="allow" class="primary">Allow</button></form>`,
    );
  }

  return app;
}

const CSS = `
:root{color-scheme:dark}*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:#15161a;color:#e8e9eb;font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;padding:16px}
.card{width:min(420px,100%);background:#202125;border:1px solid #2b2c32;border-radius:16px;padding:28px}
.logo{width:44px;height:44px;border-radius:12px;background:#3b82f6;display:grid;place-items:center;font-size:22px;color:#fff}
h1{font-size:19px;margin:16px 0 6px}.muted{color:#868890}.small{font-size:13px}.err{color:#f87171}
ul{padding-left:20px;color:#b4b6bc}li{margin:4px 0}
form{display:flex;flex-direction:column;gap:10px;margin-top:16px}form.row{flex-direction:row;justify-content:flex-end}
input{background:#1b1c20;border:1px solid #2b2c32;border-radius:8px;padding:10px 12px;color:inherit;font:inherit}
button{font:inherit;font-weight:600;border-radius:8px;padding:9px 16px;border:1px solid #2b2c32;background:#26272c;color:inherit;cursor:pointer}
button.primary{background:#3b82f6;border-color:#3b82f6;color:#fff}`;
