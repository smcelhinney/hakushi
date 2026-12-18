import { describe, expect, it } from "vitest";
import { login, parseSetCookie, unreadCount } from "./server-client";

const ORIGIN = "https://mail.example.com";
type Handler = (url: string, init?: RequestInit) => Response;
const fakeFetch = (h: Handler) => (async (url: string | URL, init?: RequestInit) => h(String(url), init)) as typeof fetch;
const json = (b: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json", ...headers } });

describe("server client", () => {
  it("parses the session cookie", () => {
    expect(parseSetCookie("ui_session=abc; Max-Age=31536000; Path=/; HttpOnly; Secure; SameSite=Lax")).toEqual({
      name: "ui_session", value: "abc", httpOnly: true, secure: true, sameSite: "lax", maxAge: 31536000, path: "/",
    });
    expect(parseSetCookie("garbage")).toBeNull();
  });

  it("signs in and returns the cookie", async () => {
    const f = fakeFetch((url, init) => {
      if (url.endsWith("/health")) return json({ ok: true });
      expect(JSON.parse(String(init?.body))).toEqual({ token: "k" });
      return json({ ok: true }, 200, { "set-cookie": "ui_session=v; Path=/; HttpOnly" });
    });
    const r = await login(ORIGIN, " k ", f);
    expect(r).toMatchObject({ ok: true, cookies: [{ name: "ui_session", value: "v" }] });
  });

  it("says when the key is wrong or the server isn't Hakushi", async () => {
    expect(await login(ORIGIN, "k", fakeFetch((u) => (u.endsWith("/health") ? json({ ok: true }) : json({ error: "wrong token" }, 401))))).toMatchObject({ ok: false, wrongKey: true });
    expect(await login(ORIGIN, "k", fakeFetch(() => new Response("<html>", { status: 200 })))).toMatchObject({ ok: false, error: expect.stringContaining("isn't a Hakushi") });
  });

  it("reads the unread count with the key as a bearer token", async () => {
    const f = fakeFetch((url, init) => {
      expect((init?.headers as Record<string, string>).authorization).toBe("Bearer k");
      return json({ items: [], unread: 7 });
    });
    expect(await unreadCount(ORIGIN, "k", f)).toBe(7);
    expect(await unreadCount(ORIGIN, "k", fakeFetch(() => json({}, 401)))).toBeNull();
  });
});
