import { beforeEach, describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { openDb, type DB } from "../src/db.js";
import { createVault } from "../src/crypto.js";
import { createApp } from "../src/app.js";
import { MailStore, type MessageInsert } from "../src/mail/store.js";
import type { SyncControl } from "../src/mail/sync-manager.js";

const TOKEN = "t".repeat(40);
const vault = createVault(randomBytes(32));
const noSync: SyncControl = { add() {}, async remove() {}, get: () => undefined, status: () => [], subscribe: () => () => {}, notify() {} };
let db: DB;
let store: MailStore;

const call = (path: string) =>
  createApp({ backgroundFetch: null, db, vault, ownerToken: TOKEN, testImap: async () => ({ ok: true, folders: [] }), sync: noSync }).request(path, {
    headers: { authorization: `Bearer ${TOKEN}` },
  });

function msg(folderId: number, accountId: number, uid: number, over: Partial<MessageInsert> = {}): MessageInsert {
  return {
    accountId, folderId, uid, messageId: `<${uid}@x>`, threadId: null, fromName: "A", fromAddr: "a@x", toAddrs: null,
    subject: `s${uid}`, date: new Date(Date.UTC(2026, 11, uid)).toISOString(), internalDate: null, seen: false, flagged: false,
    hasAttachments: false, listUnsubscribe: null, textPart: "1", htmlPart: null, ...over,
  };
}

beforeEach(() => {
  db = openDb(":memory:");
  store = new MailStore(db, vault);
  for (const name of ["Gmail", "Spacemail"]) {
    db.prepare("INSERT INTO accounts (name, email, imap_host, imap_port, username, password_enc) VALUES (?, ?, 'h', 993, 'u', ?)").run(
      name, `${name}@x`, vault.encrypt("p"),
    );
  }
  store.syncFolderList(1, [
    { path: "INBOX", name: "INBOX", flags: new Set() },
    { path: "[Gmail]", name: "[Gmail]", flags: new Set(["\\Noselect"]) },
    { path: "[Gmail]/All Mail", name: "All Mail", specialUse: "\\All", flags: new Set() },
    { path: "[Gmail]/Sent Mail", name: "Sent Mail", specialUse: "\\Sent", flags: new Set() },
  ]);
  store.syncFolderList(2, [{ path: "INBOX", name: "INBOX", flags: new Set() }]);
  const inbox1 = store.folder(1, "INBOX")!.id;
  const inbox2 = store.folder(2, "INBOX")!.id;
  store.upsertMessages([
    msg(inbox1, 1, 1),
    msg(inbox1, 1, 2, { seen: true }),
    msg(inbox1, 1, 3),
    msg(inbox2, 2, 4, { listUnsubscribe: "<mailto:u@x>" }),
  ]);
});

describe("inbox", () => {
  it("merges unread across accounts, newest first", async () => {
    const res = (await (await call("/api/inbox")).json()) as { unread: number; items: Array<{ subject: string; accountName: string; isList: boolean }> };
    expect(res.unread).toBe(3);
    expect(res.items.map((i) => i.subject)).toEqual(["s4", "s3", "s1"]);
    expect(res.items[0]).toMatchObject({ accountName: "Spacemail", isList: true });
  });

  it("can include read mail and filter by account", async () => {
    const res = (await (await call("/api/inbox?all=1&account=1")).json()) as { items: Array<{ subject: string }> };
    expect(res.items.map((i) => i.subject)).toEqual(["s3", "s2", "s1"]);
  });

  it("paginates with a cursor", async () => {
    const p1 = (await (await call("/api/inbox?limit=2")).json()) as { items: Array<{ subject: string }>; next: string };
    expect(p1.items.map((i) => i.subject)).toEqual(["s4", "s3"]);
    const p2 = (await (await call(`/api/inbox?limit=2&before=${encodeURIComponent(p1.next)}`)).json()) as {
      items: Array<{ subject: string }>; next: string | null;
    };
    expect(p2.items.map((i) => i.subject)).toEqual(["s1"]);
    expect(p2.next).toBeNull();
  });
});

describe("folders", () => {
  it("hides All Mail and non-selectable folders, counts INBOX unread from cache", async () => {
    const res = (await (await call("/api/folders")).json()) as Array<{ name: string; folders: Array<{ path: string; unread: number | null }> }>;
    expect(res.map((a) => a.name)).toEqual(["Gmail", "Spacemail"]);
    expect(res[0]!.folders.map((f) => f.path)).toEqual(["INBOX", "[Gmail]/Sent Mail"]);
    expect(res[0]!.folders[0]!.unread).toBe(2);
  });

  it("drops cached messages when UIDVALIDITY changes", () => {
    const f = store.folder(1, "INBOX")!;
    store.checkUidValidity(f, "1"); // first time: was null
    store.upsertMessages([msg(f.id, 1, 9)]);
    expect(store.localUids(f.id)).toEqual([9]);
    store.checkUidValidity(store.folder(1, "INBOX")!, "2");
    expect(store.localUids(f.id)).toEqual([]);
  });

  it("returns 503 when a folder needs syncing but the account isn't running", async () => {
    const sent = store.folder(1, "[Gmail]/Sent Mail")!;
    expect((await call(`/api/folders/${sent.id}/messages`)).status).toBe(503);
  });
});

describe("search", () => {
  it("local search matches every word across sender, subject and preview", async () => {
    const f = store.folder(1, "INBOX")!.id;
    store.upsertMessages([msg(f, 1, 20, { subject: "Shoreline Hotel booking", fromName: "Shoreline" }), msg(f, 1, 21, { subject: "Hotel offers 50% off", fromName: "Deals" })]);
    const id = db.prepare("SELECT id FROM messages WHERE uid = 20").pluck().get() as number;
    store.setPreview(id, "Your room is confirmed", "Your room is confirmed");
    const q = async (s: string) => ((await (await call(`/api/search?q=${encodeURIComponent(s)}`)).json()) as { items: Array<{ subject: string }> }).items.map((i) => i.subject);
    expect(await q("hotel")).toEqual(["Hotel offers 50% off", "Shoreline Hotel booking"]);
    expect(await q("hotel confirmed")).toEqual(["Shoreline Hotel booking"]);
    expect(await q("50%")).toEqual(["Hotel offers 50% off"]); // % is literal, not a wildcard
    expect(await q("deals")).toEqual(["Hotel offers 50% off"]);
    expect((await call("/api/search?q=")).status).toBe(400);
  });
});

describe("remote image allowlist", () => {
  it("remembers the sender's site and applies it to their other emails", async () => {
    const { siteOf } = await import("../src/mail/images.js");
    expect(siteOf("mail@updates.example-salon.com")).toBe("example-salon.com");
    expect(siteOf("news@email.bbc.co.uk")).toBe("bbc.co.uk");
    expect(siteOf("nope")).toBeNull();
    const f = store.folder(1, "INBOX")!.id;
    store.upsertMessages([msg(f, 1, 30, { fromAddr: "mail@updates.example-salon.com" }), msg(f, 1, 31, { fromAddr: "hi@example-salon.com" })]);
    const ids = (db.prepare("SELECT id FROM messages WHERE uid IN (30, 31) ORDER BY uid").all() as { id: number }[]).map((r) => r.id);
    for (const id of ids) store.setBody(id, "x", null); // body cached, so no IMAP needed
    const detail = async (id: number) => (await (await call(`/api/messages/${id}`)).json()) as { imagesAllowed: boolean; senderSite: string };
    expect(await detail(ids[0]!)).toMatchObject({ imagesAllowed: false, senderSite: "example-salon.com" });
    const add = await createApp({ backgroundFetch: null, db, vault, ownerToken: TOKEN, testImap: async () => ({ ok: true, folders: [] }), sync: noSync }).request("/api/images/allowed", {
      method: "POST", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, body: JSON.stringify({ site: "example-salon.com" }),
    });
    expect(await add.json()).toEqual(["example-salon.com"]);
    expect((await detail(ids[0]!)).imagesAllowed).toBe(true);
    expect((await detail(ids[1]!)).imagesAllowed).toBe(true); // same sender site, different address
  });
});

describe("unsubscribe memory", () => {
  it("remembers a requested unsubscribe per sender across messages", async () => {
    const f = store.folder(1, "INBOX")!.id;
    store.upsertMessages([
      msg(f, 1, 40, { fromAddr: "News@List.io", listUnsubscribe: "<https://list.io/u>" }),
      msg(f, 1, 41, { fromAddr: "news@list.io", listUnsubscribe: "<https://list.io/u>" }),
    ]);
    const [a, b] = (db.prepare("SELECT id FROM messages WHERE uid IN (40, 41) ORDER BY uid").all() as { id: number }[]).map((r) => r.id);
    for (const id of [a!, b!]) {
      store.setBody(id, "x", null);
      db.prepare("UPDATE messages SET list_unsubscribe_post = '' WHERE id = ?").run(id); // already checked: no one-click
    }
    const app = createApp({ backgroundFetch: null, db, vault, ownerToken: TOKEN, testImap: async () => ({ ok: true, folders: [] }), sync: noSync });
    const h = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" };
    expect(((await (await app.request(`/api/messages/${a}`, { headers: h })).json()) as any).unsubscribed).toBeNull();
    const r = await app.request(`/api/messages/${a}/unsubscribe/requested`, { method: "POST", headers: h, body: JSON.stringify({ method: "web" }) });
    expect(((await r.json()) as any).unsubscribed).toMatchObject({ method: "web", status: "requested" });
    // Same sender (any case), different message: still shows as requested after a "refresh".
    expect(((await (await app.request(`/api/messages/${b}`, { headers: h })).json()) as any).unsubscribed).toMatchObject({ status: "requested" });
  });
});
