import { beforeEach, describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { simpleParser } from "mailparser";
import { openDb, type DB } from "../src/db.js";
import { createVault } from "../src/crypto.js";
import { createApp } from "../src/app.js";
import { MailStore, type MessageInsert } from "../src/mail/store.js";
import { buildMessage, parseAddresses, textToHtml } from "../src/mail/send.js";
import type { SyncControl } from "../src/mail/sync-manager.js";

describe("send helpers", () => {
  it("parses address lists and rejects junk", () => {
    expect(parseAddresses(["Alice <a@x.io>, b@y.com"])).toEqual([{ name: "Alice", address: "a@x.io" }, { name: "", address: "b@y.com" }]);
    expect(() => parseAddresses(["not an address"])).toThrow(/Not an email address/);
  });

  it("turns text into safe HTML with quoted blocks", () => {
    const html = textToHtml("Hi <b>there</b>\nSee https://x.io/a\n\n> quoted\n> more");
    expect(html).toContain("Hi &lt;b&gt;there&lt;/b&gt;");
    expect(html).toContain('<a href="https://x.io/a">https://x.io/a</a>');
    expect(html).toMatch(/<blockquote[^>]*>quoted<br>more<\/blockquote>/);
  });

  it("builds a threaded message and keeps Bcc out of the headers", async () => {
    const { raw, messageId } = await buildMessage({
      from: { name: "Sam", address: "me@example.org" },
      to: [{ name: "Alice", address: "a@x.io" }],
      cc: [{ name: "", address: "c@x.io" }],
      bcc: [{ name: "", address: "secret@x.io" }],
      subject: "Re: Lunch?",
      text: "Sounds good.\n\n> Fancy lunch?",
      inReplyTo: "<orig@x.io>",
      references: ["<root@x.io>", "<orig@x.io>"],
    });
    expect(messageId).toMatch(/@example\.org>$/);
    const p = await simpleParser(raw);
    expect(p.inReplyTo).toBe("<orig@x.io>");
    expect(p.references).toEqual(["<root@x.io>", "<orig@x.io>"]);
    expect(p.from?.text).toBe('"Sam" <me@example.org>');
    expect(raw.toString()).not.toMatch(/secret@x\.io/i);
    expect(p.text).toContain("Sounds good.");
    expect(p.html).toContain("<blockquote");
  });
});

describe("draft messages", () => {
  it("keep Bcc (so the draft reopens with it), unlike sent messages", async () => {
    const base = { from: { name: "", address: "me@x.io" }, to: [{ name: "", address: "a@x.io" }], cc: [], bcc: [{ name: "", address: "hidden@x.io" }], subject: "s", text: "t" };
    const draft = await buildMessage(base, { draft: true });
    expect((await simpleParser(draft.raw)).bcc).toMatchObject({ text: "hidden@x.io" });
    const sent = await buildMessage(base);
    expect(sent.raw.toString()).not.toContain("hidden@x.io");
  });
});

describe("reply drafts", () => {
  const TOKEN = "t".repeat(40);
  const vault = createVault(randomBytes(32));
  let db: DB;
  let store: MailStore;
  let app: ReturnType<typeof createApp>;
  const noSync: SyncControl = { add() {}, async remove() {}, get: () => undefined, status: () => [], subscribe: () => () => {}, notify() {} };
  const draft = async (id: number, mode: string) =>
    (await (await app.request(`/api/messages/${id}/draft?mode=${mode}`, { headers: { authorization: `Bearer ${TOKEN}` } })).json()) as { to: string[]; cc: string[]; subject: string; text: string; accountId: number };

  beforeEach(() => {
    db = openDb(":memory:");
    store = new MailStore(db, vault);
    for (const e of ["me@example.org", "me@example.net"]) {
      db.prepare("INSERT INTO accounts (name, email, imap_host, imap_port, username, password_enc, smtp_host, smtp_port) VALUES (?, ?, 'h', 993, ?, ?, 'smtp', 465)").run(e, e, e, vault.encrypt("p"));
    }
    store.syncFolderList(1, [{ path: "INBOX", name: "INBOX", flags: new Set() }]);
    app = createApp({ backgroundFetch: null, db, vault, ownerToken: TOKEN, testImap: async () => ({ ok: true, folders: [] }), sync: noSync });
  });

  function seed(over: Partial<MessageInsert>, body: string) {
    const f = store.folder(1, "INBOX")!.id;
    store.upsertMessages([{
      accountId: 1, folderId: f, uid: 1, messageId: "<orig@x.io>", threadId: null, fromName: "Alice", fromAddr: "alice@x.io",
      toAddrs: "me@example.org, Bob <bob@x.io>", subject: "Lunch?", date: "2026-12-16T12:00:00.000Z", internalDate: null, seen: false,
      flagged: false, hasAttachments: false, listUnsubscribe: null, textPart: "1", htmlPart: null, ccAddrs: "carol@x.io, me@example.net", ...over,
    }]);
    const id = db.prepare("SELECT id FROM messages WHERE uid = 1").pluck().get() as number;
    store.setBody(id, body, null);
    return id;
  }

  it("reply goes to the sender (or Reply-To), with Re: and the quote", async () => {
    const id = seed({ replyTo: "Alice Work <alice@work.io>" }, "Fancy lunch on Friday?\nAt noon.");
    const d = await draft(id, "reply");
    expect(d.to).toEqual(["Alice Work <alice@work.io>"]);
    expect(d.cc).toEqual([]);
    expect(d.subject).toBe("Re: Lunch?");
    expect(d.text).toContain("Alice <alice@x.io> wrote:\n> Fancy lunch on Friday?\n> At noon.");
    expect(d.accountId).toBe(1);
  });

  it("reply-all copies everyone except your own addresses, without duplicates", async () => {
    const id = seed({ subject: "RE: Lunch?" }, "Hi");
    const d = await draft(id, "replyAll");
    expect(d.to).toEqual(["Alice <alice@x.io>"]);
    expect(d.cc).toEqual(["Bob <bob@x.io>", "carol@x.io"]);
    expect(d.subject).toBe("RE: Lunch?"); // no "Re: RE:"
  });

  it("mail from another of your own accounts replies back to that account", async () => {
    const id = seed({ fromName: "Sam", fromAddr: "me@example.net", toAddrs: "me@example.org", ccAddrs: null }, "Test");
    expect((await draft(id, "reply")).to).toEqual(["Sam <me@example.net>"]);
  });

  it("replying to your own sent mail goes to its recipients", async () => {
    const id = seed({ fromName: "Me", fromAddr: "me@example.org", toAddrs: "Dan <dan@x.io>", ccAddrs: null }, "Hello");
    expect((await draft(id, "reply")).to).toEqual(["Dan <dan@x.io>"]);
  });

  it("forward has no recipients and includes the original headers", async () => {
    const id = seed({}, "Original body");
    const d = await draft(id, "forward");
    expect(d.to).toEqual([]);
    expect(d.subject).toBe("Fwd: Lunch?");
    expect(d.text).toContain("---------- Forwarded message ---------\nFrom: Alice <alice@x.io>");
    expect(d.text).toContain("Original body");
  });
});
