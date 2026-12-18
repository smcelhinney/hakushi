// Turning what someone types into the server's origin, and deciding whether plain http is acceptable.

/** Hosts where plain http is fine: this machine, the LAN and .local names. Anything else must use https. */
export function isPrivateHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h.endsWith(".local") || h.endsWith(".lan") || h.endsWith(".home.arpa")) return true;
  if (h === "::1" || /^f[cd][0-9a-f]{2}:/.test(h) || h.startsWith("fe80:")) return true; // IPv6 loopback, ULA, link-local
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 100 && b >= 64 && b <= 127);
}

/**
 * "mail.example.com" → "https://mail.example.com"; "192.168.1.20:8787" → "http://192.168.1.20:8787".
 * Returns the origin only (no path), or an error people can act on.
 */
export function normaliseServer(input: string): { origin: string } | { error: string } {
  let raw = input.trim().replace(/\/+$/, "");
  if (!raw) return { error: "Enter your server's address." };
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
    const host = raw.split(/[/:]/)[0] ?? "";
    raw = `${isPrivateHost(host) ? "http" : "https"}://${raw}`;
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { error: "That doesn't look like a web address." };
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return { error: "Use an http:// or https:// address." };
  if (url.protocol === "http:" && !isPrivateHost(url.hostname))
    return { error: "Use https:// for servers on the internet. Plain http:// is only allowed on your own network." };
  if (url.username || url.password) return { error: "Leave the user name and password out of the address." };
  return { origin: url.origin };
}
