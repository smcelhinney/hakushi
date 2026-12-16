import type { DB } from "../db.js";

// Second-level suffixes where the "site" is three labels (bbc.co.uk, not co.uk).
const SECOND_LEVEL = new Set(["co.uk", "org.uk", "ac.uk", "gov.uk", "me.uk", "ltd.uk", "plc.uk", "com.au", "net.au", "org.au", "co.nz", "org.nz", "co.jp", "com.br", "co.za", "com.mx", "co.in", "com.sg", "com.hk", "co.kr", "com.tr", "com.cn"]);

/** "mail.updates.example-salon.com" → "example-salon.com"; "news.bbc.co.uk" → "bbc.co.uk". */
export function siteOf(addressOrHost: string | null | undefined): string | null {
  const host = (addressOrHost ?? "").toLowerCase().split("@").pop()!.trim().replace(/\.$/, "");
  if (!host || !host.includes(".")) return null;
  const parts = host.split(".");
  const two = parts.slice(-2).join(".");
  return SECOND_LEVEL.has(two) && parts.length >= 3 ? parts.slice(-3).join(".") : two;
}

/** Senders whose remote images load automatically (stored server-side, so it applies on every device). */
export class ImageAllowlist {
  constructor(private db: DB) {}
  list(): string[] {
    const r = this.db.prepare("SELECT value FROM settings WHERE key = 'images.allowed'").get() as { value: string } | undefined;
    return r ? (JSON.parse(r.value) as string[]) : [];
  }
  private save(list: string[]) {
    this.db
      .prepare("INSERT INTO settings (key, value) VALUES ('images.allowed', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value")
      .run(JSON.stringify([...new Set(list)].sort()));
  }
  allows(fromAddr: string | null): boolean {
    const site = siteOf(fromAddr);
    return !!site && this.list().includes(site);
  }
  allow(site: string) {
    this.save([...this.list(), site]);
  }
  remove(site: string) {
    this.save(this.list().filter((s) => s !== site));
  }
}
