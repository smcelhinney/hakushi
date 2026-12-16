import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { DB } from "../db.js";

export const ACCESS_TTL_S = 3600; // 1 hour
export const REFRESH_TTL_S = 90 * 86_400; // 90 days, rotated on every use
const CODE_TTL_S = 600;
const MAX_CLIENTS = 50;

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const now = () => Math.floor(Date.now() / 1000);
const rand = (prefix: string) => `${prefix}${randomBytes(32).toString("base64url")}`;

export type OAuthClient = { client_id: string; secret_hash: string | null; name: string | null; redirect_uris: string[]; created_at: string; last_used_at: string | null };
export class OAuthError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

/** PKCE S256: BASE64URL(SHA256(verifier)) === challenge. */
export function pkceOk(verifier: string, challenge: string): boolean {
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return false;
  const a = Buffer.from(createHash("sha256").update(verifier).digest("base64url"));
  const b = Buffer.from(challenge);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Redirect URIs must be https, or http on loopback (desktop clients). No fragments. */
export function validRedirectUri(u: string): boolean {
  try {
    const url = new URL(u);
    if (url.hash) return false;
    if (url.protocol === "https:") return true;
    return url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  } catch {
    return false;
  }
}

export class OAuthStore {
  constructor(private db: DB) {}

  registerClient(meta: { redirect_uris: string[]; client_name?: string; token_endpoint_auth_method?: string }) {
    if (!Array.isArray(meta.redirect_uris) || !meta.redirect_uris.length || !meta.redirect_uris.every((u) => typeof u === "string" && validRedirectUri(u))) {
      throw new OAuthError("invalid_redirect_uri", "redirect_uris must be https (or http on localhost)");
    }
    const count = (this.db.prepare("SELECT count(*) n FROM oauth_clients").get() as { n: number }).n;
    if (count >= MAX_CLIENTS) throw new OAuthError("invalid_client_metadata", "too many registered clients; revoke some in Settings → MCP");
    const confidential = meta.token_endpoint_auth_method === "client_secret_post" || meta.token_endpoint_auth_method === "client_secret_basic";
    const clientId = rand("cli_");
    const secret = confidential ? rand("cs_") : null;
    const name = typeof meta.client_name === "string" ? meta.client_name.slice(0, 100) : null;
    this.db
      .prepare("INSERT INTO oauth_clients (client_id, secret_hash, name, redirect_uris) VALUES (?, ?, ?, ?)")
      .run(clientId, secret ? sha(secret) : null, name, JSON.stringify(meta.redirect_uris));
    return { clientId, secret, name, authMethod: confidential ? meta.token_endpoint_auth_method! : "none" };
  }

  client(id: string): OAuthClient | null {
    const r = this.db.prepare("SELECT * FROM oauth_clients WHERE client_id = ?").get(id) as (Omit<OAuthClient, "redirect_uris"> & { redirect_uris: string }) | undefined;
    return r ? { ...r, redirect_uris: JSON.parse(r.redirect_uris) as string[] } : null;
  }

  /** Confidential clients must present their secret; public ones must not have one. */
  authenticateClient(id: string, secret: string | undefined): OAuthClient {
    const c = this.client(id);
    if (!c) throw new OAuthError("invalid_client", "unknown client", 401);
    if (c.secret_hash) {
      if (!secret || sha(secret) !== c.secret_hash) throw new OAuthError("invalid_client", "bad client credentials", 401);
    }
    return c;
  }

  issueCode(p: { clientId: string; redirectUri: string; codeChallenge: string; scope: string | null; resource: string | null }): string {
    const code = rand("code_");
    this.db
      .prepare("INSERT INTO oauth_codes (code_hash, client_id, redirect_uri, code_challenge, scope, resource, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(sha(code), p.clientId, p.redirectUri, p.codeChallenge, p.scope, p.resource, now() + CODE_TTL_S);
    return code;
  }

  /** Single use: the code is deleted whether or not the exchange succeeds. */
  redeemCode(code: string, clientId: string, redirectUri: string, verifier: string) {
    const h = sha(code);
    const row = this.db.prepare("SELECT * FROM oauth_codes WHERE code_hash = ?").get(h) as
      | { client_id: string; redirect_uri: string; code_challenge: string; scope: string | null; resource: string | null; expires_at: number }
      | undefined;
    this.db.prepare("DELETE FROM oauth_codes WHERE code_hash = ?").run(h);
    if (!row || row.expires_at < now()) throw new OAuthError("invalid_grant", "code is invalid or expired");
    if (row.client_id !== clientId) throw new OAuthError("invalid_grant", "code was issued to another client");
    if (row.redirect_uri !== redirectUri) throw new OAuthError("invalid_grant", "redirect_uri mismatch");
    if (!pkceOk(verifier, row.code_challenge)) throw new OAuthError("invalid_grant", "PKCE verification failed");
    return this.issueTokens(clientId, row.scope, row.resource);
  }

  private issueTokens(clientId: string, scope: string | null, resource: string | null) {
    const access = rand("uia_");
    const refresh = rand("uir_");
    const ins = this.db.prepare("INSERT INTO oauth_tokens (token_hash, kind, client_id, scope, resource, expires_at) VALUES (?, ?, ?, ?, ?, ?)");
    this.db.transaction(() => {
      ins.run(sha(access), "access", clientId, scope, resource, now() + ACCESS_TTL_S);
      ins.run(sha(refresh), "refresh", clientId, scope, resource, now() + REFRESH_TTL_S);
    })();
    return { access_token: access, token_type: "Bearer", expires_in: ACCESS_TTL_S, refresh_token: refresh, scope: scope ?? "mcp" };
  }

  /** Rotate: the old refresh token is revoked. Reusing a revoked one revokes everything for that client (stolen-token defence). */
  refresh(refreshToken: string, clientId: string) {
    const h = sha(refreshToken);
    const row = this.db.prepare("SELECT * FROM oauth_tokens WHERE token_hash = ? AND kind = 'refresh'").get(h) as
      | { client_id: string; scope: string | null; resource: string | null; expires_at: number; revoked: number }
      | undefined;
    if (!row || row.client_id !== clientId) throw new OAuthError("invalid_grant", "unknown refresh token");
    if (row.revoked) {
      this.db.prepare("UPDATE oauth_tokens SET revoked = 1 WHERE client_id = ?").run(clientId);
      throw new OAuthError("invalid_grant", "refresh token was already used; all tokens for this client revoked");
    }
    if (row.expires_at < now()) throw new OAuthError("invalid_grant", "refresh token expired");
    this.db.prepare("UPDATE oauth_tokens SET revoked = 1 WHERE token_hash = ?").run(h);
    return this.issueTokens(clientId, row.scope, row.resource);
  }

  /** Returns the client for a valid, unexpired, unrevoked access token (and notes when it was last used). */
  verifyAccessToken(token: string, resource: string): OAuthClient | null {
    if (!token.startsWith("uia_")) return null;
    const row = this.db.prepare("SELECT client_id, resource, expires_at, revoked FROM oauth_tokens WHERE token_hash = ? AND kind = 'access'").get(sha(token)) as
      | { client_id: string; resource: string | null; expires_at: number; revoked: number }
      | undefined;
    if (!row || row.revoked || row.expires_at < now()) return null;
    if (row.resource && row.resource.replace(/\/$/, "") !== resource.replace(/\/$/, "")) return null; // audience check (RFC 8707)
    this.db.prepare("UPDATE oauth_clients SET last_used_at = datetime('now') WHERE client_id = ?").run(row.client_id);
    return this.client(row.client_id);
  }

  listClients() {
    return (this.db.prepare("SELECT client_id, name, created_at, last_used_at, redirect_uris FROM oauth_clients ORDER BY created_at DESC").all() as Array<{
      client_id: string; name: string | null; created_at: string; last_used_at: string | null; redirect_uris: string;
    }>).map((c) => ({
      clientId: c.client_id,
      name: c.name,
      createdAt: c.created_at,
      lastUsedAt: c.last_used_at,
      redirectHost: (() => { try { return new URL((JSON.parse(c.redirect_uris) as string[])[0]!).host; } catch { return null; } })(),
      connected: !!this.db.prepare("SELECT 1 FROM oauth_tokens WHERE client_id = ? AND revoked = 0 AND expires_at > ?").get(c.client_id, now()),
    }));
  }

  revokeClient(id: string) {
    this.db.prepare("DELETE FROM oauth_clients WHERE client_id = ?").run(id);
  }

  /** Housekeeping: drop expired codes and long-dead tokens. */
  sweep() {
    this.db.prepare("DELETE FROM oauth_codes WHERE expires_at < ?").run(now());
    this.db.prepare("DELETE FROM oauth_tokens WHERE expires_at < ?").run(now() - 86_400);
  }
}
