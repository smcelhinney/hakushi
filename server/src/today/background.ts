import { createHash } from "node:crypto";
import type { DB } from "../db.js";
import type { Vault } from "../crypto.js";

export type Background = {
  date: string; // YYYY-MM-DD in the viewer's zone
  provider: "unsplash" | "picsum";
  url: string; // hotlinked image URL (Unsplash guidelines require hotlinking)
  color: string | null; // average colour, shown while the image loads
  author: string;
  authorUrl: string | null;
  photoUrl: string; // the photo's page on Unsplash
};

export type BackgroundConfig = { enabled: boolean; query: string };
const DEFAULTS: BackgroundConfig = { enabled: true, query: "landscape nature" };
const UTM = "utm_source=unified_inbox&utm_medium=referral";
const withUtm = (u: string) => `${u}${u.includes("?") ? "&" : "?"}${UTM}`;

/**
 * One photo per day for the Today screen. With an Unsplash access key: the Unsplash API (random, themed, landscape).
 * Without one: Lorem Picsum, which serves Unsplash photos and needs no key. Cached per date.
 */
export class BackgroundService {
  private inflight = new Map<string, Promise<Background | null>>();

  constructor(
    private db: DB,
    private vault: Vault,
    private fetchImpl: typeof fetch = fetch,
    private log: (m: string) => void = () => {},
  ) {}

  private get(key: string) {
    return (this.db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | undefined)?.value;
  }
  private set(key: string, value: string | null) {
    if (value === null) this.db.prepare("DELETE FROM settings WHERE key = ?").run(key);
    else this.db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(key, value);
  }

  config(): BackgroundConfig & { hasUnsplashKey: boolean } {
    const raw = this.get("bg.config");
    return { ...DEFAULTS, ...(raw ? JSON.parse(raw) : {}), hasUnsplashKey: !!this.get("bg.unsplash_key") };
  }

  update(p: Partial<BackgroundConfig> & { unsplashKey?: string }) {
    const { unsplashKey, ...cfg } = p;
    const { hasUnsplashKey: _, ...current } = this.config();
    this.set("bg.config", JSON.stringify({ ...current, ...cfg }));
    if (unsplashKey !== undefined) this.set("bg.unsplash_key", unsplashKey.trim() ? this.vault.encrypt(unsplashKey.trim()) : null);
    this.set("bg.cache", null); // settings changed: pick again
  }

  async forDate(date: string): Promise<Background | null> {
    const cfg = this.config();
    if (!cfg.enabled) return null;
    const cached = this.get("bg.cache");
    if (cached) {
      const bg = JSON.parse(cached) as Background;
      if (bg.date === date) return bg;
    }
    if (!this.inflight.has(date)) this.inflight.set(date, this.pick(date, cfg).finally(() => this.inflight.delete(date)));
    return this.inflight.get(date)!;
  }

  private async pick(date: string, cfg: BackgroundConfig): Promise<Background | null> {
    const keyEnc = this.get("bg.unsplash_key");
    let bg: Background | null = null;
    if (keyEnc) {
      try {
        bg = await this.fromUnsplash(date, this.vault.decrypt(keyEnc), cfg.query);
      } catch (err) {
        this.log(`unsplash background failed, using picsum: ${(err as Error).message}`);
      }
    }
    if (!bg) {
      try {
        bg = await this.fromPicsum(date);
      } catch (err) {
        this.log(`picsum background failed: ${(err as Error).message}`);
        return null;
      }
    }
    this.set("bg.cache", JSON.stringify(bg));
    return bg;
  }

  private async fromUnsplash(date: string, key: string, query: string): Promise<Background> {
    const u = new URL("https://api.unsplash.com/photos/random");
    u.searchParams.set("orientation", "landscape");
    u.searchParams.set("content_filter", "high");
    if (query.trim()) u.searchParams.set("query", query.trim());
    const headers = { authorization: `Client-ID ${key}`, "accept-version": "v1" };
    const res = await this.fetchImpl(u, { headers, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`Unsplash ${res.status}`);
    const p = (await res.json()) as {
      urls: { raw: string };
      color?: string;
      user: { name: string; links: { html: string } };
      links: { html: string; download_location: string };
    };
    // Unsplash asks apps to ping download_location when a photo is used.
    void this.fetchImpl(p.links.download_location, { headers }).catch(() => {});
    return {
      date,
      provider: "unsplash",
      url: `${p.urls.raw}&w=2400&q=80&fm=jpg&fit=crop`,
      color: p.color ?? null,
      author: p.user.name,
      authorUrl: withUtm(p.user.links.html),
      photoUrl: withUtm(p.links.html),
    };
  }

  private async fromPicsum(date: string): Promise<Background> {
    // Deterministic per date: same photo all day, a different one tomorrow.
    const h = createHash("sha256").update(date).digest();
    const page = 1 + (h[0]! % 10);
    const res = await this.fetchImpl(`https://picsum.photos/v2/list?page=${page}&limit=100`, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`Picsum ${res.status}`);
    const list = ((await res.json()) as Array<{ id: string; author: string; width: number; height: number; url: string }>).filter(
      (p) => p.width >= p.height * 1.3,
    );
    if (!list.length) throw new Error("no landscape photos");
    const p = list[h.readUInt16BE(1) % list.length]!;
    return {
      date,
      provider: "picsum",
      url: `https://picsum.photos/id/${p.id}/2400/1350`,
      color: null,
      author: p.author,
      authorUrl: null,
      photoUrl: withUtm(p.url),
    };
  }
}
