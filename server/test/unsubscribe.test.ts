import { describe, expect, it } from "vitest";
import { oneClickUnsubscribe, parseUnsubscribe } from "../src/mail/unsubscribe.js";

describe("List-Unsubscribe", () => {
  it("parses https, mailto and the one-click marker", () => {
    expect(parseUnsubscribe("<mailto:unsub@x.io?subject=stop>, <https://x.io/u/123>", "List-Unsubscribe=One-Click")).toEqual({
      https: "https://x.io/u/123", mailto: { to: "unsub@x.io", subject: "stop", body: "" }, oneClick: true,
    });
    expect(parseUnsubscribe("<https://x.io/u>", null)).toMatchObject({ oneClick: false });
    expect(parseUnsubscribe("<mailto:leave@list.io>", null)).toEqual({ https: null, mailto: { to: "leave@list.io", subject: "unsubscribe", body: "" }, oneClick: false });
    expect(parseUnsubscribe("<http://insecure.io/u>", "List-Unsubscribe=One-Click")).toBeNull();
    expect(parseUnsubscribe(null, null)).toBeNull();
  });

  it("one-click POSTs the RFC 8058 body to public https hosts only", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fake = (async (url: URL, init: RequestInit) => (calls.push({ url: String(url), init }), new Response("", { status: 200 }))) as unknown as typeof fetch;
    const pub = async () => [{ address: "93.184.216.34" }];
    expect(await oneClickUnsubscribe("https://x.io/u/1", fake, pub as never)).toEqual({ ok: true, status: 200 });
    expect(calls[0]!.init.method).toBe("POST");
    expect(calls[0]!.init.body).toBe("List-Unsubscribe=One-Click");
    expect(calls[0]!.init.redirect).toBe("manual");

    const lan = async () => [{ address: "192.168.1.50" }];
    expect((await oneClickUnsubscribe("https://evil.example/u", fake, lan as never)).error).toMatch(/private network/);
    expect((await oneClickUnsubscribe("https://127.0.0.1/u", fake, pub as never)).error).toMatch(/private network/);
    expect((await oneClickUnsubscribe("http://x.io/u", fake, pub as never)).error).toMatch(/https/);
    expect((await oneClickUnsubscribe("https://x.io:8443/u", fake, pub as never)).error).toMatch(/port/);
    expect(calls).toHaveLength(1);
  });
});
