import { createHash, timingSafeEqual } from "node:crypto";
import type { Context, MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";

export const SESSION_COOKIE = "ui_session";
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const sha = (s: string) => createHash("sha256").update(s).digest();

/** The cookie holds a value derived from the owner token, not the token itself. Rotating the token logs everyone out. */
export const sessionValue = (ownerToken: string) => createHash("sha256").update(`session:${ownerToken}`).digest("hex");

export function tokenMatches(candidate: string | undefined, expected: string): boolean {
  return !!candidate && timingSafeEqual(sha(candidate), sha(expected));
}

/**
 * Owner auth: `Authorization: Bearer <token>` (scripts, MCP clients) or the session cookie (web UI).
 * Cookie requests that change state must also send `X-UI: 1`. Browsers can't add that header cross-site
 * without a CORS preflight we never allow, so this blocks CSRF (the cookie itself is SameSite=Lax).
 */
export function ownerAuth(ownerToken: string): MiddlewareHandler {
  const session = sessionValue(ownerToken);
  return async (c, next) => {
    const header = c.req.header("authorization") ?? "";
    if (header.startsWith("Bearer ") && tokenMatches(header.slice(7).trim(), ownerToken)) return next();
    if (tokenMatches(getCookie(c, SESSION_COOKIE), session)) {
      if (!SAFE_METHODS.has(c.req.method) && c.req.header("x-ui") !== "1") return c.json({ error: "missing X-UI header" }, 403);
      return next();
    }
    return c.json({ error: "unauthorized" }, 401);
  };
}

const isHttps = (c: Context) => c.req.header("x-forwarded-proto") === "https" || new URL(c.req.url).protocol === "https:";

export function startSession(c: Context, ownerToken: string) {
  setCookie(c, SESSION_COOKIE, sessionValue(ownerToken), {
    httpOnly: true,
    // Lax (not Strict) so the OAuth consent page sees the session when a client like claude.ai sends you there.
    // CSRF is still blocked: cookie-authenticated writes need the X-UI header, which other sites can't send.
    sameSite: "Lax",
    secure: isHttps(c),
    path: "/",
    maxAge: 60 * 60 * 24 * 365,
  });
}

export function endSession(c: Context) {
  deleteCookie(c, SESSION_COOKIE, { path: "/" });
}
