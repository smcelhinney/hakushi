import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

export type Unsubscribe = { https: string | null; mailto: { to: string; subject: string; body: string } | null; oneClick: boolean };

/** Parse List-Unsubscribe (+ List-Unsubscribe-Post) per RFC 2369 / RFC 8058. */
export function parseUnsubscribe(header: string | null, post: string | null): Unsubscribe | null {
  if (!header) return null;
  const urls = [...header.matchAll(/<([^>]+)>/g)].map((m) => m[1]!.trim());
  const https = urls.find((u) => /^https:\/\//i.test(u)) ?? null;
  const mailtoUrl = urls.find((u) => /^mailto:/i.test(u));
  let mailto: Unsubscribe["mailto"] = null;
  if (mailtoUrl) {
    try {
      const u = new URL(mailtoUrl);
      const to = decodeURIComponent(u.pathname);
      if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) mailto = { to, subject: u.searchParams.get("subject") ?? "unsubscribe", body: u.searchParams.get("body") ?? "" };
    } catch {
      /* malformed */
    }
  }
  if (!https && !mailto) return null;
  return { https, mailto, oneClick: !!https && /List-Unsubscribe=One-Click/i.test(post ?? "") };
}

function privateAddress(ip: string): boolean {
  if (isIP(ip) === 4) {
    const [a, b] = ip.split(".").map(Number) as [number, number];
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const v = ip.toLowerCase();
  return v === "::1" || v === "::" || v.startsWith("fc") || v.startsWith("fd") || v.startsWith("fe80") || v.startsWith("::ffff:127.") || v.startsWith("::ffff:10.") || v.startsWith("::ffff:192.168.");
}

/**
 * RFC 8058 one-click: POST "List-Unsubscribe=One-Click" to the https URL. The URL comes from an untrusted email
 * and the request is made from the home server, so only public https hosts are allowed (no LAN, no redirects).
 */
export async function oneClickUnsubscribe(url: string, fetchImpl: typeof fetch = fetch, resolve = (h: string) => lookup(h, { all: true })): Promise<{ ok: boolean; status?: number; error?: string }> {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return { ok: false, error: "invalid unsubscribe link" };
  }
  if (u.protocol !== "https:" || u.username || u.password) return { ok: false, error: "only plain https unsubscribe links are allowed" };
  if (u.port && u.port !== "443") return { ok: false, error: "unusual port refused" };
  const host = u.hostname.replace(/^\[|\]$/g, "");
  const addrs = isIP(host) ? [{ address: host }] : await resolve(host).catch(() => []);
  if (!addrs.length) return { ok: false, error: "couldn't resolve the unsubscribe host" };
  if (addrs.some((a) => privateAddress(a.address))) return { ok: false, error: "refused: the link points at a private network address" };
  try {
    const res = await fetchImpl(u, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", "user-agent": "UnifiedInbox/1.0 (one-click unsubscribe)" },
      body: "List-Unsubscribe=One-Click",
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
    });
    return { ok: res.status >= 200 && res.status < 400, status: res.status };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}
