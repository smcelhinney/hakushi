import { beforeEach, describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { openDb, type DB } from "../src/db.js";
import { createVault } from "../src/crypto.js";
import { MailStore, type MessageInsert } from "../src/mail/store.js";
import { DraftService } from "../src/mail/drafts.js";
import type { SyncControl } from "../src/mail/sync-manager.js";

const vault = createVault(randomBytes(32));
let db: DB;
let store: MailStore;
let drafts: DraftService;
let draftsFolderId: number;
let uid: number;
let saved: string[];
let deleted: number[];
let gate: Promise<void> | null;
let fail: string | null;

/** A fake IMAP account: saveDraft "uploads" by inserting a row into the cached Drafts folder. */
const account = {
  async saveDraft(raw: Buffer) {
    if (gate) await gate;
    if (fail) throw new Error(fail);
    saved.push(raw.toString());
    const m: MessageInsert = {
      accountId: 1, folderId: draftsFolderId, uid: ++uid, messageId: `<d${uid}@x>`, threadId: null, fromName: null, fromAddr: "me@x.io", toAddrs: "bob@x.io",
      subject: /Subject: (.*)/.exec(raw.toString())?.[1] ?? "", date: new Date().toISOString(), internalDate: null, seen: true, flagged: false, hasAttachments: false,
      listUnsubscribe: null, textPart: "1", htmlPart: null,
    };
    store.upsertMessages([m]);
    return (db.prepare("SELECT id FROM messages WHERE folder_id = ? AND uid = ?").get(draftsFolderId, uid) as { id: number }).id;
  },
  async deleteOnServer(id: number) {
    deleted.push(id);
    db.prepare("DELETE FROM messages WHERE id = ?").run(id);
  },
  async syncFolder() {},
  async fetchRaw() {
    return Buffer.from("From: me@x.io\r\nTo: Carol <carol@x.io>\r\nSubject: From my phone\r\n\r\nWritten elsewhere\r\n");
  },
};
const sync: SyncControl = { add() {}, async remove() {}, status: () => [], subscribe: () => () => {}, notify() {}, get: () => account as never };

beforeEach(() => {
  db = openDb(":memory:");
  store = new MailStore(db, vault);
  db.prepare("INSERT INTO accounts (name, email, imap_host, imap_port, username, password_enc) VALUES ('Me', 'me@x.io', 'h', 993, 'u', ?)").run(vault.encrypt("p"));
  store.syncFolderList(1, [{ path: "INBOX", name: "INBOX", flags: new Set() }, { path: "Drafts", name: "Drafts", specialUse: "\\Drafts", flags: new Set() }]);
  draftsFolderId = store.folder(1, "Drafts")!.id;
  db.prepare("UPDATE folders SET synced_at = datetime('now') WHERE id = ?").run(draftsFolderId);
  uid = 0;
  saved = [];
  deleted = [];
  gate = null;
  fail = null;
  drafts = new DraftService(db, store, sync);
});

const input = { accountId: 1, to: ["bob@x.io"], subject: "Hello", text: "First" };

describe("local-first drafts", () => {
  it("saves instantly, then mirrors to the Drafts folder in the background", async () => {
    let release!: () => void;
    gate = new Promise((r) => (release = r));
    const id = drafts.save(input);
    // Visible straight away, before the upload finishes.
    expect(drafts.count(1)).toBe(1);
    const [row] = await drafts.list({ refresh: false });
    expect(row).toMatchObject({ id, subject: "Hello", body: "First", sync_status: "pending" });
    release();
    await drafts.idle();
    expect(saved).toHaveLength(1);
    expect((await drafts.list({ refresh: false }))[0]).toMatchObject({ sync_status: "synced" });
    expect((await drafts.open(id)).text).toBe("First");
  });

  it("an edit during upload wins, and the stale server copy is removed", async () => {
    let release!: () => void;
    gate = new Promise((r) => (release = r));
    const id = drafts.save(input);
    await new Promise((r) => setTimeout(r, 10)); // upload of v1 in flight
    drafts.save({ ...input, text: "Second" }, id);
    gate = null;
    release();
    await drafts.idle();
    expect(saved).toHaveLength(2);
    expect(saved[1]).toContain("Second");
    const remotes = db.prepare("SELECT count(*) n FROM messages WHERE folder_id = ?").get(draftsFolderId) as { n: number };
    expect(remotes.n).toBe(1); // only the latest copy is left on the server
    expect(deleted).toHaveLength(1);
    expect((await drafts.list({ refresh: false }))[0]).toMatchObject({ body: "Second", sync_status: "synced" });
  });

  it("removal is instant; the server copy is deleted in the background", async () => {
    const id = drafts.save(input);
    await drafts.idle();
    drafts.remove(id);
    expect(drafts.count(1)).toBe(0);
    expect(await drafts.list({ refresh: false })).toHaveLength(0);
    await drafts.idle();
    expect(deleted).toHaveLength(1);
    expect(db.prepare("SELECT count(*) n FROM local_drafts").get()).toEqual({ n: 0 });
  });

  it("a draft deleted before its upload finishes leaves nothing on the server", async () => {
    let release!: () => void;
    gate = new Promise((r) => (release = r));
    const id = drafts.save(input);
    await new Promise((r) => setTimeout(r, 10));
    drafts.remove(id); // no remote copy yet: the row goes at once
    release();
    await drafts.idle();
    expect(db.prepare("SELECT count(*) n FROM messages WHERE folder_id = ?").get(draftsFolderId)).toEqual({ n: 0 });
  });

  it("marks failures and keeps the draft locally", async () => {
    fail = "NO [OVERQUOTA]";
    const id = drafts.save(input);
    await drafts.idle();
    drafts.stop();
    expect((await drafts.list({ refresh: false }))[0]).toMatchObject({ id, sync_status: "error", sync_error: "NO [OVERQUOTA]" });
  });

  it("rejects bad addresses up front", () => {
    expect(() => drafts.save({ ...input, to: ["not an address"] })).toThrow();
    expect(drafts.count(1)).toBe(0);
  });

  it("imports drafts made in other apps and loads their content on open", async () => {
    await account.saveDraft(Buffer.from("Subject: From my phone\r\n\r\nx"));
    saved = [];
    const items = await drafts.list();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ subject: "From my phone", sync_status: "synced", loaded: 0 });
    const d = await drafts.open(items[0]!.id);
    expect(d).toMatchObject({ to: ["Carol <carol@x.io>"], text: "Written elsewhere" });
    // Gone on the server (sent from the phone) → gone here.
    db.prepare("DELETE FROM messages WHERE folder_id = ?").run(draftsFolderId);
    expect(await drafts.list()).toHaveLength(0);
    expect(saved).toHaveLength(0);
  });
});
