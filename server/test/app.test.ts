import { beforeEach, describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { openDb, type DB } from "../src/db.js";
import { createVault } from "../src/crypto.js";
import { createApp } from "../src/app.js";
import type { ImapCredentials, ImapTester } from "../src/imap/test-connection.js";
import type { SyncControl } from "../src/mail/sync-manager.js";

const TOKEN = "t".repeat(40);
const vault = createVault(randomBytes(32));

let db: DB;
let seen: ImapCredentials[];
let imapOk: boolean;
const fakeImap: ImapTester = async (creds) => {
  seen.push(creds);
  return imapOk ? { ok: true, folders: ["INBOX", "Sent"] } : { ok: false, error: "Login failed." };
};

let syncCalls: string[];
const fakeSync: SyncControl = {
  add: (id) => void syncCalls.push(`add:${id}`),
  remove: async (id) => void syncCalls.push(`remove:${id}`),
  get: () => undefined,
  status: () => [],
  subscribe: () => () => {},
  notify() {},
};

function call(method: string, path: string, body?: unknown, token: string | null = TOKEN) {
  const app = createApp({ backgroundFetch: null, db, vault, ownerToken: TOKEN, testImap: fakeImap, sync: fakeSync });
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  return app.request(path, { method, headers, body: body ? JSON.stringify(body) : undefined });
}

beforeEach(() => {
  db = openDb(":memory:");
  seen = [];
  imapOk = true;
  syncCalls = [];
});

describe("auth", () => {
  it("health is public", async () => {
    expect((await call("GET", "/health", undefined, null)).status).toBe(200);
  });
  it("api needs the owner token", async () => {
    expect((await call("GET", "/api/accounts", undefined, null)).status).toBe(401);
    expect((await call("GET", "/api/accounts", undefined, "wrong")).status).toBe(401);
    expect((await call("GET", "/api/accounts")).status).toBe(200);
  });
});

describe("accounts", () => {
  it("adds a Gmail account from the preset and stores the password encrypted", async () => {
    const res = await call("POST", "/api/accounts", { preset: "gmail", email: "me@gmail.com", password: "app-pass" });
    expect(res.status).toBe(201);
    const json = (await res.json()) as Record<string, unknown>;
    expect(json).toMatchObject({ email: "me@gmail.com", imapHost: "imap.gmail.com", imapPort: 993, folders: ["INBOX", "Sent"] });
    expect(json).not.toHaveProperty("password");
    expect(json).not.toHaveProperty("passwordEnc");
    expect(seen[0]).toMatchObject({ host: "imap.gmail.com", username: "me@gmail.com", password: "app-pass" });

    const stored = db.prepare("SELECT password_enc FROM accounts").get() as { password_enc: string };
    expect(stored.password_enc).not.toContain("app-pass");
    expect(vault.decrypt(stored.password_enc)).toBe("app-pass");
  });

  it("adds an iCloud account with a separate username and STARTTLS sending", async () => {
    const res = await call("POST", "/api/accounts", { preset: "icloud", email: "me@example.com", username: "me@icloud.com", password: "x" });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ imapHost: "imap.mail.me.com", username: "me@icloud.com", smtpHost: "smtp.mail.me.com", smtpPort: 587, smtpSecure: false });
  });

  it("accepts a custom host", async () => {
    const res = await call("POST", "/api/accounts", {
      imapHost: "imap.example.com", imapPort: 143, imapSecure: false, email: "a@example.com", password: "p",
    });
    expect(res.status).toBe(201);
    expect(seen[0]).toMatchObject({ host: "imap.example.com", port: 143, secure: false });
  });

  it("refuses to save credentials that fail", async () => {
    imapOk = false;
    const res = await call("POST", "/api/accounts", { preset: "spacemail", email: "a@b.com", password: "bad" });
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ error: "connection_failed", detail: "Login failed." });
    expect(db.prepare("SELECT count(*) n FROM accounts").get()).toEqual({ n: 0 });
  });

  it("validates input", async () => {
    expect((await call("POST", "/api/accounts", { email: "a@b.com", password: "p" })).status).toBe(400);
    expect((await call("POST", "/api/accounts", { preset: "gmail", email: "nope", password: "p" })).status).toBe(400);
  });

  it("tests without saving", async () => {
    const res = await call("POST", "/api/accounts/test", { preset: "gmail", email: "me@gmail.com", password: "x" });
    expect(await res.json()).toEqual({ ok: true, folders: ["INBOX", "Sent"] });
    expect(db.prepare("SELECT count(*) n FROM accounts").get()).toEqual({ n: 0 });
  });

  it("lists, renames and deletes", async () => {
    await call("POST", "/api/accounts", { preset: "gmail", email: "me@gmail.com", password: "x", name: "Personal" });
    const list = (await (await call("GET", "/api/accounts")).json()) as Array<{ id: number; name: string }>;
    expect(list).toHaveLength(1);
    expect(list[0]!.name).toBe("Personal");

    const patched = await call("PATCH", `/api/accounts/${list[0]!.id}`, { name: "Gmail", colour: "#ff8800" });
    expect(await patched.json()).toMatchObject({ name: "Gmail", colour: "#ff8800" });

    expect((await call("DELETE", `/api/accounts/${list[0]!.id}`)).status).toBe(204);
    expect(syncCalls).toEqual([`add:${list[0]!.id}`, `remove:${list[0]!.id}`]);
    expect((await call("GET", `/api/accounts/${list[0]!.id}`)).status).toBe(404);
  });
});

describe("account avatars", () => {
  it("serves the Gravatar via the server (SHA-256 of the address), 404 when there is none, and caches", async () => {
    db.prepare("INSERT INTO accounts (name, email, imap_host, imap_port, username, password_enc) VALUES ('A', ' Me@Example.com ', 'h', 993, 'u', ?)").run(vault.encrypt("p"));
    db.prepare("INSERT INTO accounts (name, email, imap_host, imap_port, username, password_enc) VALUES ('B', 'nobody@example.com', 'h', 993, 'u', ?)").run(vault.encrypt("p"));
    const { createHash } = await import("node:crypto");
    const meHash = createHash("sha256").update("me@example.com").digest("hex");
    const calls: string[] = [];
    const fakeFetch = (async (url: string) => {
      calls.push(String(url));
      return String(url).includes(meHash) ? new Response(new Uint8Array([137, 80, 78, 71]), { headers: { "content-type": "image/png" } }) : new Response("", { status: 404 });
    }) as unknown as typeof fetch;
    const { accountRoutes } = await import("../src/routes/accounts.js");
    const app = accountRoutes({ db, vault, testImap: fakeImap, sync: fakeSync, fetchImpl: fakeFetch });
    const a = await app.request("/1/avatar");
    expect(a.status).toBe(200);
    expect(a.headers.get("content-type")).toBe("image/png");
    expect(calls[0]).toBe(`https://gravatar.com/avatar/${meHash}?s=96&d=404`);
    expect((await app.request("/2/avatar")).status).toBe(404);
    await app.request("/1/avatar");
    expect(calls).toHaveLength(2); // second request for account 1 served from cache
  });
});
