import { beforeEach, describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { openDb, type DB } from "../src/db.js";
import { createVault } from "../src/crypto.js";
import { BackgroundService } from "../src/today/background.js";

const vault = createVault(randomBytes(32));
let db: DB;
let calls: string[];

const picsumList = Array.from({ length: 100 }, (_, i) => ({ id: String(i), author: `Author ${i}`, width: i % 3 === 0 ? 1000 : 3000, height: 2000, url: `https://unsplash.com/photos/p${i}` }));
const fakeFetch = (async (input: string | URL) => {
  const url = String(input);
  calls.push(url);
  if (url.startsWith("https://picsum.photos/v2/list")) return new Response(JSON.stringify(picsumList));
  if (url.startsWith("https://api.unsplash.com/photos/random"))
    return new Response(JSON.stringify({ urls: { raw: "https://images.unsplash.com/photo-1?ixid=x" }, color: "#264653", user: { name: "Ansel", links: { html: "https://unsplash.com/@ansel" } }, links: { html: "https://unsplash.com/photos/abc", download_location: "https://api.unsplash.com/photos/abc/download" } }));
  if (url.includes("/download")) return new Response("{}");
  return new Response("nope", { status: 404 });
}) as unknown as typeof fetch;

beforeEach(() => {
  db = openDb(":memory:");
  calls = [];
});

describe("daily background", () => {
  it("uses Picsum without a key: landscape only, stable for the day, new tomorrow, cached", async () => {
    const bg = new BackgroundService(db, vault, fakeFetch);
    const a = await bg.forDate("2026-12-16");
    expect(a).toMatchObject({ provider: "picsum", date: "2026-12-16" });
    expect(a!.url).toMatch(/^https:\/\/picsum\.photos\/id\/\d+\/2400\/1350$/);
    expect(Number(a!.url.split("/")[4]) % 3).not.toBe(0); // portrait ones filtered out
    expect(a!.photoUrl).toContain("utm_source=hakushi");
    const again = await bg.forDate("2026-12-16");
    expect(again).toEqual(a);
    expect(calls).toHaveLength(1); // cached
    const tomorrow = await bg.forDate("2026-12-17");
    expect(tomorrow!.date).toBe("2026-12-17");
  });

  it("uses the Unsplash API with a key, pings download_location, and keeps the key encrypted", async () => {
    const bg = new BackgroundService(db, vault, fakeFetch);
    bg.update({ unsplashKey: "secret-access-key", query: "mountains" });
    expect(bg.config()).toMatchObject({ hasUnsplashKey: true, query: "mountains" });
    expect(JSON.stringify(db.prepare("SELECT value FROM settings").all())).not.toContain("secret-access-key");
    const b = await bg.forDate("2026-12-16");
    expect(b).toMatchObject({ provider: "unsplash", author: "Ansel", color: "#264653" });
    expect(b!.url).toBe("https://images.unsplash.com/photo-1?ixid=x&w=2400&q=80&fm=jpg&fit=crop");
    expect(calls[0]).toContain("query=mountains");
    expect(calls[0]).toContain("orientation=landscape");
    await new Promise((r) => setTimeout(r, 0));
    expect(calls.some((c) => c.endsWith("/download"))).toBe(true);
  });

  it("swaps today's photo for a different random one and caches it", async () => {
    const bg = new BackgroundService(db, vault, fakeFetch);
    const first = await bg.forDate("2026-12-16");
    for (let i = 0; i < 5; i++) {
      const prev = (await bg.forDate("2026-12-16"))!;
      const next = await bg.next("2026-12-16");
      expect(next).toMatchObject({ provider: "picsum", date: "2026-12-16" });
      expect(next!.url).not.toBe(prev.url);
      expect(Number(next!.url.split("/")[4]) % 3).not.toBe(0); // still landscape only
      expect(await bg.forDate("2026-12-16")).toEqual(next); // the new one sticks for the rest of the day
    }
    expect(first).toBeTruthy();
  });

  it("asks Unsplash again with the theme when there's a key", async () => {
    const bg = new BackgroundService(db, vault, fakeFetch);
    bg.update({ unsplashKey: "k", query: "kyoto" });
    await bg.forDate("2026-12-16");
    calls = [];
    const next = await bg.next("2026-12-16");
    expect(next).toMatchObject({ provider: "unsplash" });
    expect(calls.filter((c) => c.startsWith("https://api.unsplash.com/photos/random")).every((c) => c.includes("query=kyoto"))).toBe(true);
  });

  it("can be turned off", async () => {
    const bg = new BackgroundService(db, vault, fakeFetch);
    bg.update({ enabled: false });
    expect(await bg.forDate("2026-12-16")).toBeNull();
    expect(calls).toHaveLength(0);
  });
});
