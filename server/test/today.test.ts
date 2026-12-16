import { beforeEach, describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { openDb, type DB } from "../src/db.js";
import { createVault } from "../src/crypto.js";
import { MailStore, type MessageInsert } from "../src/mail/store.js";
import { AiSettings } from "../src/ai/settings.js";
import { CalStore } from "../src/cal/store.js";
import { TodayService, briefContext } from "../src/today/service.js";

const vault = createVault(randomBytes(32));
let db: DB, store: MailStore, ai: AiSettings, cal: CalStore, briefCalls: string[];
const START = new Date("2026-12-16T00:00:00Z");

function mail(uid: number, subject: string, triage?: { category: string; needs_reply?: number; is_spam?: number; summary?: string; mentioned_date?: string }, seen = false) {
  const f = store.folder(1, "INBOX")!.id;
  const row: MessageInsert = {
    accountId: 1, folderId: f, uid, messageId: null, threadId: null, fromName: "Alice", fromAddr: "a@x.io", toAddrs: null, subject,
    date: new Date(Date.UTC(2026, 11, 15, uid)).toISOString(), internalDate: null, seen, flagged: false, hasAttachments: false,
    listUnsubscribe: null, textPart: "1", htmlPart: null,
  };
  store.upsertMessages([row]);
  const id = db.prepare("SELECT id FROM messages WHERE folder_id = ? AND uid = ?").pluck().get(f, uid) as number;
  if (triage) {
    db.prepare("INSERT INTO triage (message_id, category, needs_reply, is_spam, summary, mentioned_date) VALUES (?, ?, ?, ?, ?, ?)").run(
      id, triage.category, triage.needs_reply ?? 0, triage.is_spam ?? 0, triage.summary ?? null, triage.mentioned_date ?? null,
    );
  }
  return id;
}

const fakeClaude = () => ({ brief: async (ctx: string) => (briefCalls.push(ctx), { headline: "Busy Thursday", items: [{ icon: "reply", text: "Reply to Alice" }, { icon: "dentist", text: "Dentist Thu 09:00" }] }) });
const service = () => new TodayService(db, cal, ai, () => {}, fakeClaude as never);

beforeEach(() => {
  db = openDb(":memory:");
  store = new MailStore(db, vault);
  ai = new AiSettings(db, vault);
  cal = new CalStore(db, vault);
  briefCalls = [];
  db.prepare("INSERT INTO accounts (name, email, imap_host, imap_port, username, password_enc) VALUES ('A (a@x.io)', 'a@x.io', 'h', 993, 'u', ?)").run(vault.encrypt("p"));
  store.syncFolderList(1, [{ path: "INBOX", name: "INBOX", flags: new Set() }]);
  db.prepare("INSERT INTO cal_accounts (name, server_url, username, password_enc) VALUES ('N', 'https://n', 'u', ?)").run(vault.encrypt("p"));
  cal.syncCalendarList(1, [{ url: "/cal/", name: "Personal", colour: "#00679e" }]);
  cal.applyObjects(1, [
    { url: "/cal/d.ics", etag: "1", ics: "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:x\r\nBEGIN:VEVENT\r\nUID:d\r\nDTSTART:20261217T090000Z\r\nDTEND:20261217T100000Z\r\nSUMMARY:Dentist\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n" },
    { url: "/cal/old.ics", etag: "1", ics: "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:x\r\nBEGIN:VEVENT\r\nUID:o\r\nDTSTART:20261101T090000Z\r\nDTEND:20261101T100000Z\r\nSUMMARY:Old\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n" },
  ]);
});

describe("Today", () => {
  it("groups unread inbox mail and picks events + mentioned dates in the window", () => {
    mail(1, "Lunch?", { category: "people", needs_reply: 1, summary: "Alice asks about lunch" });
    mail(2, "Hi from Bob", { category: "people" });
    mail(3, "Hotel confirmed", { category: "booking", mentioned_date: "2026-12-19" }, true); // read, but its date counts
    mail(4, "Your receipt", { category: "receipt" });
    mail(5, "Weekly digest", { category: "newsletter" });
    mail(6, "WIN", { category: "marketing", is_spam: 1 });
    mail(7, "Not sorted yet");
    const g = service().gather(START, 4);
    const subjects = (k: keyof typeof g.mail) => g.mail[k].map((m) => m.subject);
    expect(subjects("needs_reply")).toEqual(["Lunch?"]);
    expect(subjects("people")).toEqual(["Hi from Bob"]);
    expect(subjects("bookings")).toEqual([]); // the hotel mail is read
    expect(subjects("updates")).toEqual(["Your receipt"]);
    expect(subjects("newsletters")).toEqual(["Weekly digest"]);
    expect(subjects("spam")).toEqual(["WIN"]);
    expect(subjects("other")).toEqual(["Not sorted yet"]);
    expect(g.events.map((e) => e.title)).toEqual(["Dentist"]);
    expect(g.mentioned.map((m) => m.subject)).toEqual(["Hotel confirmed"]);
  });

  it("brief context uses the viewer's time zone and fences email as untrusted", () => {
    mail(1, "Lunch?", { category: "people", needs_reply: 1, summary: "Alice asks about lunch" });
    const ctx = briefContext(service().gather(START, 4), "America/New_York");
    expect(ctx).toContain("Thu 17 Dec, 04:00: Dentist [Personal]"); // 09:00 UTC = 04:00 New York
    expect(ctx).toContain("<emails>");
    expect(ctx).toContain('From Alice: "Lunch?" — Alice asks about lunch');
    expect(ctx).not.toContain("WIN");
  });

  it("only generates a brief when AI + Claude are set, and reuses it until inputs change", async () => {
    const t = service();
    expect(await t.brief(START, "UTC")).toBeNull();
    ai.update({ enabled: true, jevKey: "j", claudeKey: "c", briefModel: "claude-haiku-5-5" });
    const first = await t.brief(START, "UTC");
    expect(first).toMatchObject({ headline: "Busy Thursday", model: "claude-haiku-5-5" });
    await t.brief(START, "UTC");
    expect(briefCalls).toHaveLength(1); // cached
    mail(9, "New thing", { category: "people" });
    await t.brief(START, "UTC");
    expect(briefCalls).toHaveLength(2); // inputs changed
    await t.brief(START, "UTC", { force: true });
    expect(briefCalls).toHaveLength(3);
  });
});
