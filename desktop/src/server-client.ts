// Talking to a Hakushi server from the main process: checking it's there, signing in, reading the unread count.

export type Cookie = { name: string; value: string; httpOnly: boolean; secure: boolean; sameSite: "lax" | "strict" | "no_restriction"; maxAge?: number; path: string };

/** Parse one Set-Cookie header into what Electron's cookie store needs. */
export function parseSetCookie(header: string): Cookie | null {
  const [pair, ...attrs] = header.split(";").map((s) => s.trim());
  const eq = pair?.indexOf("=") ?? -1;
  if (!pair || eq < 1) return null;
  const c: Cookie = { name: pair.slice(0, eq), value: pair.slice(eq + 1), httpOnly: false, secure: false, sameSite: "lax", path: "/" };
  for (const a of attrs) {
    const [k = "", v = ""] = a.split("=");
    const key = k.toLowerCase();
    if (key === "httponly") c.httpOnly = true;
    else if (key === "secure") c.secure = true;
    else if (key === "path") c.path = v || "/";
    else if (key === "max-age" && /^\d+$/.test(v)) c.maxAge = Number(v);
    else if (key === "samesite") c.sameSite = v.toLowerCase() === "strict" ? "strict" : v.toLowerCase() === "none" ? "no_restriction" : "lax";
  }
  return c;
}

export type LoginResult = { ok: true; cookies: Cookie[] } | { ok: false; error: string; wrongKey?: boolean };

const TIMEOUT = 12_000;

/** Check the address is a Hakushi server, then exchange the owner key for its session cookie. */
export async function login(origin: string, key: string, fetchImpl: typeof fetch = fetch): Promise<LoginResult> {
  try {
    const health = await fetchImpl(`${origin}/health`, { signal: AbortSignal.timeout(TIMEOUT) });
    const body = (await health.json().catch(() => null)) as { ok?: boolean } | null;
    if (!health.ok || body?.ok !== true) return { ok: false, error: "That address answered, but it isn't a Hakushi server." };
  } catch (e) {
    return { ok: false, error: `Couldn't reach the server. ${describe(e)}` };
  }
  try {
    const res = await fetchImpl(`${origin}/api/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: key.trim() }),
      signal: AbortSignal.timeout(TIMEOUT),
    });
    if (res.status === 401) return { ok: false, wrongKey: true, error: "The server didn't accept that owner key." };
    if (!res.ok) return { ok: false, error: `The server said ${res.status} ${res.statusText}.` };
    const cookies = res.headers.getSetCookie().map(parseSetCookie).filter((c): c is Cookie => !!c);
    if (!cookies.length) return { ok: false, error: "The server signed you in but sent no session. Is something in front of it removing cookies?" };
    return { ok: true, cookies };
  } catch (e) {
    return { ok: false, error: `Couldn't reach the server. ${describe(e)}` };
  }
}

/** Unread count in the unified inbox, or null if it couldn't be read. */
export async function unreadCount(origin: string, key: string, fetchImpl: typeof fetch = fetch): Promise<number | null> {
  try {
    const res = await fetchImpl(`${origin}/api/inbox?limit=1`, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(TIMEOUT) });
    if (!res.ok) return null;
    const body = (await res.json()) as { unread?: unknown };
    return typeof body.unread === "number" ? body.unread : null;
  } catch {
    return null;
  }
}

function describe(e: unknown): string {
  const err = e as { name?: string; cause?: { code?: string; message?: string }; message?: string };
  if (err?.name === "TimeoutError") return "It took too long to answer.";
  const code = err?.cause?.code;
  if (code === "ENOTFOUND") return "That name doesn't resolve.";
  if (code === "ECONNREFUSED") return "Nothing is listening at that address.";
  if (code && /CERT|SSL|TLS/.test(code)) return "Its HTTPS certificate isn't trusted.";
  return err?.cause?.message ?? err?.message ?? "";
}
