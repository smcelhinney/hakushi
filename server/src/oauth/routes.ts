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
      { resource: resourceUrl(c), authorization_servers: [baseUrl(c)], bearer_methods_supported: ["header"], scopes_supported: ["mcp"], resource_name: "Hakushi" },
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
<title>Hakushi · Connect</title><style>${CSS}</style></head><body><main class="card">${body}</main></body></html>`,
      status as 200,
      { "X-Frame-Options": "DENY", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'", "Referrer-Policy": "no-referrer", ...NO_STORE },
    );
  }
  function errorPage(c: Context, msg: string) {
    return page(c, `${LOGO}<h1>Can't connect</h1><p class="muted">${esc(msg)}</p>`, 400);
  }
  function consentPage(c: Context, reqId: string, p: Pending, error?: string) {
    const name = esc(p.clientName || "An app");
    const host = esc(new URL(p.redirectUri).host);
    if (!loggedIn(c)) {
      return page(
        c,
        `${LOGO}<h1>Sign in to connect ${name}</h1>
<p class="muted">Paste your owner token (OWNER_TOKEN in .env) to continue.</p>
${error ? `<p class="err">${esc(error)}</p>` : ""}
<form method="post" action="/oauth/authorize"><input type="hidden" name="request" value="${reqId}">
<input type="password" name="token" placeholder="Owner token" autocomplete="current-password" autofocus required>
<button name="action" value="login" class="primary">Sign in</button></form>`,
      );
    }
    return page(
      c,
      `${LOGO}<h1>Allow ${name} to use your Hakushi?</h1>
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

/** The Hakushi mark, outlined (brand/hakushi-mark.svg); inline so the strict CSP still allows it. */
const LOGO = `<svg class="logo" viewBox="0 0 92 124" width="33" height="44" aria-hidden="true"><rect stroke="currentColor" x="2" y="2" width="88" height="120" rx="6" fill="none" stroke-width="4"/><path fill="currentColor" d="M46.33 44.84L46.33 44.84Q44.25 44.84 42.99 43.82Q41.73 42.79 41.73 40.86L41.73 40.86Q41.73 39.02 42.99 37.94Q44.25 36.86 46.46 36.86L46.46 36.86Q47.14 36.86 47.84 36.94L47.84 36.94Q47.81 35.72 47.77 34.27Q47.74 32.83 47.68 31.32L47.68 31.32Q46.31 31.40 45.02 31.43Q43.73 31.45 42.80 31.43L42.80 31.43Q42.15 31.40 41.72 30.95Q41.29 30.49 41.31 29.84L41.31 29.84Q41.37 29.22 41.82 28.79Q42.28 28.36 42.90 28.38L42.90 28.38Q43.81 28.41 45.04 28.40Q46.28 28.38 47.63 28.31L47.63 28.31Q47.61 27.32 47.61 26.41Q47.61 25.50 47.61 24.69L47.61 24.69Q47.61 24.04 48.05 23.59Q48.49 23.13 49.14 23.13L49.14 23.13Q49.82 23.13 50.26 23.59Q50.70 24.04 50.70 24.69L50.70 24.69Q50.70 25.50 50.71 26.36Q50.73 27.21 50.73 28.10L50.73 28.10Q51.87 27.99 52.82 27.89Q53.77 27.79 54.42 27.68L54.42 27.68Q55.04 27.55 55.56 27.93Q56.08 28.31 56.19 28.93L56.19 28.93Q56.29 29.55 55.91 30.07Q55.54 30.59 54.91 30.67L54.91 30.67Q54.18 30.78 53.10 30.89Q52.03 31.01 50.78 31.11L50.78 31.11Q50.83 32.93 50.88 34.62Q50.93 36.31 50.96 37.61L50.96 37.61Q52.39 38.08 53.65 38.73Q54.91 39.38 55.85 40.08L55.85 40.08Q56.37 40.47 56.47 41.11Q56.58 41.75 56.21 42.27L56.21 42.27Q55.85 42.79 55.21 42.92Q54.57 43.05 54.05 42.66L54.05 42.66Q53.40 42.16 52.62 41.70Q51.84 41.23 51.01 40.86L51.01 40.86Q50.75 44.84 46.33 44.84ZM37.67 44.87L37.67 44.87Q37.02 44.97 36.50 44.61Q35.98 44.24 35.85 43.62L35.85 43.62Q35.70 42.76 35.62 41.28Q35.54 39.80 35.52 37.95Q35.49 36.11 35.53 34.12Q35.57 32.13 35.67 30.24Q35.78 28.36 35.94 26.81Q36.11 25.26 36.35 24.30L36.35 24.30Q36.50 23.68 37.05 23.34Q37.60 23.00 38.22 23.16L38.22 23.16Q38.84 23.31 39.18 23.86Q39.52 24.41 39.36 25.03L39.36 25.03Q39.13 25.99 38.97 27.45Q38.82 28.90 38.71 30.63Q38.61 32.36 38.57 34.18Q38.53 36.00 38.56 37.71Q38.58 39.41 38.67 40.80Q38.77 42.19 38.92 43.07L38.92 43.07Q39.05 43.70 38.67 44.22Q38.30 44.74 37.67 44.87ZM46.33 41.90L46.33 41.90Q47.94 41.90 47.94 40.37L47.94 40.37Q47.94 40.29 47.93 40.16Q47.92 40.03 47.92 39.88L47.92 39.88Q47.14 39.72 46.33 39.72L46.33 39.72Q45.53 39.72 45.15 40.03Q44.77 40.34 44.77 40.84L44.77 40.84Q44.77 41.33 45.14 41.62Q45.50 41.90 46.33 41.90ZM50.99 73.20L50.99 73.20Q50.47 73.57 49.82 73.45Q49.17 73.33 48.81 72.84L48.81 72.84Q47.93 71.57 46.82 70.19Q45.72 68.81 44.62 67.55Q43.53 66.29 42.65 65.40L42.65 65.40Q41.11 63.90 40.59 62.57Q40.07 61.24 40.62 59.93Q41.17 58.62 42.78 57.11L42.78 57.11Q43.32 56.62 44.09 55.86Q44.86 55.11 45.72 54.25Q46.57 53.39 47.38 52.53Q48.19 51.68 48.84 51.00L48.84 51.00Q49.28 50.53 49.94 50.52Q50.60 50.51 51.07 50.95L51.07 50.95Q51.54 51.36 51.55 52.03Q51.57 52.69 51.12 53.16L51.12 53.16Q50.21 54.15 49.11 55.25Q48.00 56.36 46.96 57.36Q45.92 58.36 45.17 59.03L45.17 59.03Q44.16 59.97 43.83 60.63Q43.51 61.30 43.83 61.95Q44.16 62.60 45.07 63.56L45.07 63.56Q45.95 64.47 47.08 65.74Q48.21 67.02 49.36 68.39Q50.50 69.77 51.36 71.02L51.36 71.02Q51.75 71.51 51.63 72.18Q51.51 72.84 50.99 73.20ZM45.18 100.97L45.18 100.97Q42.06 100.97 40.28 99.42Q38.50 97.88 38.50 94.45L38.50 94.45L38.50 80.59Q38.50 79.94 38.96 79.48Q39.41 79.03 40.06 79.03L40.06 79.03Q40.71 79.03 41.17 79.48Q41.62 79.94 41.62 80.59L41.62 80.59L41.62 94.45Q41.62 96.37 42.49 97.12Q43.36 97.88 45.18 97.88L45.18 97.88Q46.80 97.88 48.21 97.02Q49.63 96.16 50.51 94.26L50.51 94.26Q50.80 93.67 51.42 93.46Q52.05 93.25 52.62 93.54L52.62 93.54Q53.22 93.80 53.41 94.42Q53.61 95.04 53.35 95.64L53.35 95.64Q52.20 98.22 50.01 99.59Q47.81 100.97 45.18 100.97Z"/></svg>`;

const CSS = `
:root{color-scheme:light;--bg:#F6F1E7;--card:#FBF8F2;--ink:#1E1C1A;--dim:#3D3832;--muted:#6B655C;--line:#DDD5C5;--field:#FFFDF8;--accent:#C2412D;--err:#A3123A}
@media (prefers-color-scheme:dark){:root{color-scheme:dark;--bg:#1E1C1A;--card:#23201D;--ink:#F6F1E7;--dim:#D9D2C5;--muted:#A69F94;--line:#34302B;--field:#2B2825;--accent:#E0664F;--err:#FF7A93}}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--ink);font:15px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;padding:16px}
.card{width:min(420px,100%);background:var(--card);border:1px solid var(--line);border-radius:14px;padding:28px}
.logo{display:block;color:var(--ink)}
h1{font-size:19px;font-weight:600;margin:16px 0 6px}.muted{color:var(--muted)}.small{font-size:13px}.err{color:var(--err)}
ul{padding-left:20px;color:var(--dim)}li{margin:4px 0}
form{display:flex;flex-direction:column;gap:10px;margin-top:16px}form.row{flex-direction:row;justify-content:flex-end}
input{background:var(--field);border:1px solid var(--line);border-radius:8px;padding:10px 12px;color:inherit;font:inherit}
input:focus,button:focus-visible{outline:2px solid var(--accent);outline-offset:1px}
button{font:inherit;font-weight:600;border-radius:8px;padding:9px 16px;border:1px solid var(--line);background:var(--field);color:inherit;cursor:pointer}
button.primary{background:var(--ink);border-color:var(--ink);color:var(--bg)}`;
