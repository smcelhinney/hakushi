import { describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { openDb } from "../src/db.js";
import { createVault } from "../src/crypto.js";
import { createApp } from "../src/app.js";
import type { SyncControl } from "../src/mail/sync-manager.js";

const TOKEN = "s".repeat(40);
let listener: ((id: number) => void) | undefined;
const sync: SyncControl = {
  add() {}, async remove() {}, get: () => undefined, status: () => [],
  subscribe: (fn) => { listener = fn; return () => { listener = undefined; }; }, notify() {},
};
const app = createApp({ db: openDb(":memory:"), vault: createVault(randomBytes(32)), ownerToken: TOKEN, testImap: async () => ({ ok: true, folders: [] }), sync });
const json = { "content-type": "application/json" };

async function login(): Promise<string> {
  const res = await app.request("/api/login", { method: "POST", headers: json, body: JSON.stringify({ token: TOKEN }) });
  expect(res.status).toBe(200);
  const cookie = res.headers.get("set-cookie")!;
  expect(cookie).toMatch(/HttpOnly/i);
  expect(cookie).toMatch(/SameSite=Lax/i);
  expect(cookie).not.toContain(TOKEN);
  return cookie.split(";")[0]!;
}

describe("session cookie", () => {
  it("rejects a wrong token", async () => {
    const res = await app.request("/api/login", { method: "POST", headers: json, body: JSON.stringify({ token: "nope" }) });
    expect(res.status).toBe(401);
  });

  it("lets the cookie read, and write only with X-UI", async () => {
    const cookie = await login();
    expect((await app.request("/api/me", { headers: { cookie } })).status).toBe(200);
    const patch = (h: Record<string, string>) => app.request("/api/accounts/1", { method: "PATCH", headers: { ...json, cookie, ...h }, body: "{}" });
    expect((await patch({})).status).toBe(403);
    expect((await patch({ "x-ui": "1" })).status).toBe(404); // passed auth; account doesn't exist
  });

  it("logout clears the cookie", async () => {
    const res = await app.request("/api/logout", { method: "POST" });
    expect(res.headers.get("set-cookie")).toMatch(/ui_session=;/);
  });
});

describe("events stream", () => {
  it("sends hello, then a coalesced 'changed' event", async () => {
    const cookie = await login();
    const ctrl = new AbortController();
    const res = await app.request("/api/events", { headers: { cookie }, signal: ctrl.signal });
    expect(res.headers.get("content-type")).toMatch(/text\/event-stream/);
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    let buf = "";
    const readUntil = async (needle: string) => {
      while (!buf.includes(needle)) buf += dec.decode((await reader.read()).value);
    };
    await readUntil("event: hello");
    listener!(1);
    listener!(2);
    listener!(1);
    await readUntil("event: changed");
    await readUntil("\n\n");
    expect(buf).toMatch(/data: \{"accounts":\[1,2\]\}/);
    ctrl.abort();
    await reader.cancel().catch(() => {});
  });
});
