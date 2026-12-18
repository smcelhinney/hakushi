import { beforeEach, describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { openDb, type DB } from "../src/db.js";
import { createVault } from "../src/crypto.js";
import { createApp } from "../src/app.js";
import { MailStore, type MessageInsert } from "../src/mail/store.js";
import type { SyncControl } from "../src/mail/sync-manager.js";

const TOKEN = "t".repeat(40);
const vault = createVault(randomBytes(32));
let db: DB, store: MailStore, app: ReturnType<typeof createApp>, moved: Array<[number, number]>;
const fakeSync: SyncControl = {
  add() {}, async remove() {}, status: () => [{ accountId: 1, state: "idle", lastError: null, lastSyncAt: null }], subscribe: () => () => {}, notify() {},
  get: () => ({ move: async (id: number, folderId: number) => void moved.push([id, folderId]) }) as never,
};
const call = async (method: string, path: string, body?: unknown) => {
  const r = await app.request(path, { method, headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: (await r.json()) as any };
};
const msg = (uid: number, folder: string, fromAddr: string): MessageInsert => ({
  accountId: 1, folderId: store.folder(1, folder)!.id, uid, messageId: null, threadId: null, fromName: "Cash", fromAddr, toAddrs: "me@fernbrook.me",
  subject: `m${uid}`, date: new Date().toISOString(), internalDate: null, seen: false, flagged: false, hasAttachments: false, listUnsubscribe: null, textPart: "1", htmlPart: null,
});
const idOf = (uid: number) => db.prepare("SELECT id FROM messages WHERE uid = ?").pluck().get(uid) as number;

beforeEach(() => {
  db = openDb(":memory:");
  store = new MailStore(db, vault);
  db.prepare("INSERT INTO accounts (name, email, imap_host, imap_port, username, password_enc) VALUES ('Me', 'me@fernbrook.me', 'h', 993, 'u', ?)").run(vault.encrypt("p"));
  store.syncFolderList(1, [{ path: "INBOX", name: "INBOX", flags: new Set() }, { path: "Spam", name: "Spam", specialUse: "\\Junk", flags: new Set() }]);
  store.upsertMessages([msg(1, "INBOX", "info@email.cashmachine.test"), msg(2, "INBOX", "Info+promo@Email.CashMachine.test"), msg(3, "Spam", "info@email.cashmachine.test"), msg(4, "INBOX", "other@spam.test")]);
  for (const uid of [1, 2, 3, 4]) db.prepare("INSERT INTO triage (message_id, category, is_spam, spam_prob) VALUES (?, 'marketing', 1, 0.98)").run(idOf(uid));
  moved = [];
  app = createApp({ backgroundFetch: null, db, vault, ownerToken: TOKEN, testImap: async () => ({ ok: true, folders: [] }), sync: fakeSync });
});

describe("not spam", () => {
  it("clears the mark on all their cached mail, trusts the sender and lifts an address block", async () => {
    await call("POST", "/api/blocklist", { sender: "info@email.cashmachine.test", kind: "address", action: "trash", moveExisting: false });
    const r = await call("POST", `/api/messages/${idOf(1)}/not-spam`, {});
    expect(r.json).toMatchObject({ ok: true, trusted: "info@email.cashmachine.test", cleared: 3, movedToInbox: false, unblocked: "info@email.cashmachine.test" });
    const spam = db.prepare("SELECT m.uid, t.is_spam FROM triage t JOIN messages m ON m.id = t.message_id ORDER BY m.uid").all();
    expect(spam).toEqual([{ uid: 1, is_spam: 0 }, { uid: 2, is_spam: 0 }, { uid: 3, is_spam: 0 }, { uid: 4, is_spam: 1 }]);
    expect((await call("GET", "/api/trusted")).json.entries.map((e: any) => e.pattern)).toEqual(["info@email.cashmachine.test"]);
    expect((await call("GET", "/api/blocklist")).json.entries).toEqual([]);
  });

  it("moves a message out of the spam folder into the inbox", async () => {
    const r = await call("POST", `/api/messages/${idOf(3)}/not-spam`, { trust: false });
    expect(r.json).toMatchObject({ ok: true, trusted: null, movedToInbox: true });
    expect(moved).toEqual([[idOf(3), store.folder(1, "INBOX")!.id]]);
    expect((await call("GET", "/api/trusted")).json.entries).toEqual([]);
  });

  it("manages the trusted list directly", async () => {
    const add = await call("POST", "/api/trusted", { sender: "Other+x@Spam.test" });
    expect(add).toMatchObject({ status: 201, json: { entry: { pattern: "other@spam.test" } } });
    expect((db.prepare("SELECT is_spam FROM triage WHERE message_id = ?").get(idOf(4)) as { is_spam: number }).is_spam).toBe(0);
    expect((await call("POST", "/api/trusted", { sender: "nope" })).status).toBe(400);
    expect((await call("DELETE", `/api/trusted/${add.json.entry.id}`)).status).toBe(200);
  });
});
