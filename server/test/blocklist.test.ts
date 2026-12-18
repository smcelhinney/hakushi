import { beforeEach, describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { openDb, type DB } from "../src/db.js";
import { createVault } from "../src/crypto.js";
import { MailStore, type MessageInsert } from "../src/mail/store.js";
import { BlockList, entryMatches, normaliseAddress } from "../src/mail/blocklist.js";
import type { SyncControl } from "../src/mail/sync-manager.js";

const vault = createVault(randomBytes(32));
let db: DB, store: MailStore, moves: Array<{ path: string; uids: number[]; target: string }>;
const fakeAccount = {
  blockTarget: (a: string) => ({ junk: "Junk", trash: "Trash", archive: "Archive" })[a]!,
  moveUids: async (path: string, uids: number[], target: string) => void moves.push({ path, uids, target }),
  folderUidsFrom: async () => [] as number[],
  junkPath: () => "Junk",
};
const sync: SyncControl = { add() {}, async remove() {}, status: () => [], subscribe: () => () => {}, notify() {}, get: () => fakeAccount as never };

beforeEach(() => {
  db = openDb(":memory:");
  store = new MailStore(db, vault);
  db.prepare("INSERT INTO accounts (name, email, imap_host, imap_port, username, password_enc) VALUES ('Me', 'me@fernbrook.me', 'h', 993, 'u', ?)").run(vault.encrypt("p"));
  db.prepare("INSERT INTO accounts (name, email, imap_host, imap_port, username, password_enc) VALUES ('G', 'me@gmail.com', 'h', 993, 'u', ?)").run(vault.encrypt("p"));
  store.syncFolderList(1, [{ path: "INBOX", name: "INBOX", flags: new Set() }, { path: "Junk", name: "Junk", specialUse: "\\Junk", flags: new Set() }]);
  moves = [];
});

const mail = (uid: number, fromAddr: string, folder = "INBOX"): MessageInsert => ({
  accountId: 1, folderId: store.folder(1, folder)!.id, uid, messageId: null, threadId: null, fromName: null, fromAddr, toAddrs: "me@fernbrook.me",
  subject: `m${uid}`, date: new Date().toISOString(), internalDate: null, seen: false, flagged: false, hasAttachments: false, listUnsubscribe: null, textPart: "1", htmlPart: null,
});
const blockedFlags = () => (db.prepare("SELECT uid, blocked FROM messages ORDER BY uid").all() as Array<{ uid: number; blocked: number }>).map((r) => `${r.uid}:${r.blocked}`);

describe("matching", () => {
  it("normalises addresses: case, display name and +tags", () => {
    expect(normaliseAddress(" Deals+Winter@Trailhead.CO ")).toBe("deals@trailhead.co");
    expect(normaliseAddress("Prize <WIN+x@claim.biz>")).toBe("win@claim.biz");
  });
  it("matches an address exactly and a domain with its subdomains", () => {
    expect(entryMatches({ kind: "address", pattern: "deals@trailhead.co" }, "Deals+news@trailhead.co")).toBe(true);
    expect(entryMatches({ kind: "address", pattern: "deals@trailhead.co" }, "support@trailhead.co")).toBe(false);
    expect(entryMatches({ kind: "domain", pattern: "trailhead.co" }, "x@mail.trailhead.co")).toBe(true);
    expect(entryMatches({ kind: "domain", pattern: "trailhead.co" }, "x@nottrailhead.co")).toBe(false);
  });
});

describe("block list", () => {
  it("refuses your own addresses and domains, and flags shared providers", () => {
    const b = new BlockList(db, sync);
    expect(b.add("ME@fernbrook.me", "address", "junk")).toMatchObject({ error: expect.stringContaining("own") });
    expect(b.add("anyone@fernbrook.me", "domain", "junk")).toMatchObject({ error: expect.stringContaining("own domain") });
    expect(b.check("gmail.com", "domain")).toMatchObject({ pattern: "gmail.com", sharedProvider: true }); // gmail is shared, not "yours"
    expect(b.add("not an address", "address", "junk")).toMatchObject({ error: expect.any(String) });
  });

  it("hides matching inbox mail at once, catches new mail, moves it, counts hits, and unhides on unblock", async () => {
    store.upsertMessages([mail(1, "deals@trailhead.co"), mail(2, "friend@quillnote.me")]);
    const b = new BlockList(db, sync);
    const e = b.add("deals@trailhead.co", "address", "junk");
    if ("error" in e) throw new Error(e.error);
    expect(blockedFlags()).toEqual(["1:1", "2:0"]);
    store.upsertMessages([mail(3, "Deals+Xmas@Trailhead.co")]); // new mail arrives
    b.onChanged(1);
    expect(blockedFlags()).toEqual(["1:1", "2:0", "3:1"]);
    expect(await b.enforce(1)).toBe(2);
    expect(moves).toEqual([{ path: "INBOX", uids: [1, 3], target: "Junk" }]);
    expect(b.list()[0]).toMatchObject({ hits: 2, lastHitAt: expect.any(String) });
    b.remove(e.id);
    expect(blockedFlags()).toEqual(["1:0", "2:0", "3:0"]); // (still cached here because the fake doesn't move)
  });

  it("blocks a domain into Trash", async () => {
    store.upsertMessages([mail(1, "a@news.trailhead.co"), mail(2, "b@trailhead.co"), mail(3, "c@other.co")]);
    const b = new BlockList(db, sync);
    b.add("trailhead.co", "domain", "trash");
    expect(await b.enforce(1)).toBe(2);
    expect(moves).toEqual([{ path: "INBOX", uids: [1, 2], target: "Trash" }]);
  });

  it("also clears the spam folder when the destination is Trash or Archive, but leaves spam alone for Junk", async () => {
    store.upsertMessages([mail(10, "spam@outlook.test", "Junk"), mail(11, "other@outlook.test", "Junk")]);
    const b = new BlockList(db, sync);
    const e = b.add("spam@outlook.test", "address", "junk");
    if ("error" in e) throw new Error(e.error);
    expect(blockedFlags()).toEqual(["10:0", "11:0"]); // already in Junk: nothing to do
    b.add("spam@outlook.test", "address", "trash"); // same sender, now to Trash
    expect(blockedFlags()).toEqual(["10:1", "11:0"]);
    expect(await b.enforce(1)).toBe(1);
    expect(moves).toEqual([{ path: "Junk", uids: [10], target: "Trash" }]);
  });
});
