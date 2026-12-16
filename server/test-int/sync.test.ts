// End-to-end against a real IMAP server (Dovecot in Podman). Run with:
//   podman run -d --name ui-dovecot --network ui-test -e USER_PASSWORD=pass docker.io/dovecot/dovecot:latest
//   NET=ui-test scripts/node.sh npm run test:imap -w server
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { ImapFlow } from "imapflow";
import { openDb, type DB } from "../src/db.js";
import { createVault } from "../src/crypto.js";
import { createApp } from "../src/app.js";
import { MailStore } from "../src/mail/store.js";
import { SyncManager } from "../src/mail/sync-manager.js";
import { testImapWith } from "../src/imap/test-connection.js";

const HOST = process.env.IMAP_TEST_HOST ?? "ui-dovecot";
const PORT = Number(process.env.IMAP_TEST_PORT ?? 31143);
const USER = `user${Date.now()}`; // Dovecot test image: any user, password "pass", fresh mailbox
const extras = { tls: { rejectUnauthorized: false } };
const TOKEN = "t".repeat(40);

let db: DB;
let sync: SyncManager;
let admin: ImapFlow;
let app: ReturnType<typeof createApp>;

const api = async (method: string, path: string, body?: unknown) => {
  const res = await app.request(path, {
    method,
    headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: (await res.json().catch(() => null)) as any };
};

const until = async <T>(fn: () => T | Promise<T>, what: string, ms = 10_000): Promise<T> => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 200));
  }
};

const mail = (o: { from: string; subject: string; body: string; headers?: string; contentType?: string; date?: Date }) =>
  [
    `From: ${o.from}`,
    `To: ${USER}@test`,
    `Subject: ${o.subject}`,
    `Date: ${(o.date ?? new Date()).toUTCString()}`,
    `Message-ID: <${randomBytes(6).toString("hex")}@test>`,
    `MIME-Version: 1.0`,
    o.headers,
    `Content-Type: ${o.contentType ?? "text/plain; charset=utf-8"}`,
    "",
    o.body,
  ]
    .filter((l) => l !== undefined)
    .join("\r\n");

const days = (n: number) => new Date(Date.now() - n * 86_400_000);

beforeAll(async () => {
  admin = new ImapFlow({ host: HOST, port: PORT, secure: false, auth: { user: USER, pass: "pass" }, logger: false, ...extras });
  await admin.connect();
  await admin.append("INBOX", mail({ from: "Alice <alice@test>", subject: "Lunch?", body: "Fancy lunch on Friday?\r\n> quoted old text" }));
  await admin.append(
    "INBOX",
    mail({
      from: "News <news@test>",
      subject: "Weekly digest",
      headers: "List-Unsubscribe: <mailto:unsub@test>",
      contentType: "text/html; charset=utf-8",
      body: "<html><body><p>Top&nbsp;stories <b>this week</b></p></body></html>",
    }),
    ["\\Seen"],
  );
  await admin.append(
    "INBOX",
    [
      `From: Bob <bob@test>`, `To: ${USER}@test`, `Subject: Invoice`, `Date: ${new Date().toUTCString()}`,
      `Message-ID: <inv@test>`, `MIME-Version: 1.0`, `Content-Type: multipart/mixed; boundary="b1"`, ``,
      `--b1`, `Content-Type: text/plain; charset=iso-8859-1`, `Content-Transfer-Encoding: quoted-printable`, ``,
      `Caf=E9 invoice attached.`, `--b1`, `Content-Type: application/pdf; name="inv.pdf"`,
      `Content-Disposition: attachment; filename="inv.pdf"`, `Content-Transfer-Encoding: base64`, ``, `JVBERi0xLjQK`, `--b1--`, ``,
    ].join("\r\n"),
  );
  await admin.append("INBOX", mail({ from: "Old <old@test>", subject: "Old and read", body: "x", date: days(60) }), ["\\Seen"], days(60));
  await admin.append("INBOX", mail({ from: "Old <old@test>", subject: "Old but unread", body: "y", date: days(90) }), [], days(90));
  for (let i = 1; i <= 3; i++) await admin.append("Sent", mail({ from: `${USER}@test`, subject: `Sent ${i}`, body: "s" }), ["\\Seen"]);

  db = openDb(":memory:");
  const vault = createVault(randomBytes(32));
  sync = new SyncManager(new MailStore(db, vault), { clientExtras: extras, workerIdleMs: 2_000 });
  app = createApp({ db, vault, ownerToken: TOKEN, testImap: (c) => testImapWith(c, extras), sync });
});

afterAll(async () => {
  await sync?.stopAll();
  await admin?.logout();
});

describe("mail sync against Dovecot", () => {
  let ids: Record<string, number> = {};

  it("adds the account and syncs INBOX (window + all unread)", async () => {
    const add = await api("POST", "/api/accounts", {
      imapHost: HOST, imapPort: PORT, imapSecure: false, email: `${USER}@example.com`, username: USER, password: "pass", name: "Test",
    });
    expect(add.status).toBe(201);
    await sync.get(add.json.id)!.whenReady();

    const all = await api("GET", "/api/inbox?all=1");
    const subjects = all.json.items.map((i: any) => i.subject);
    expect(subjects).toEqual(expect.arrayContaining(["Lunch?", "Weekly digest", "Invoice", "Old but unread"]));
    expect(subjects).not.toContain("Old and read");
    ids = Object.fromEntries(all.json.items.map((i: any) => [i.subject, i.id]));

    const unread = await api("GET", "/api/inbox");
    expect(unread.json.unread).toBe(3);
    expect(unread.json.items.find((i: any) => i.subject === "Invoice")).toMatchObject({ hasAttachments: true, from: { name: "Bob" } });
    expect(all.json.items.find((i: any) => i.subject === "Weekly digest")).toMatchObject({ isList: true, seen: true });
  });

  it("lists folders", async () => {
    const f = await api("GET", "/api/folders");
    expect(f.json[0].folders.map((x: any) => x.path)).toEqual(expect.arrayContaining(["INBOX", "Sent", "Trash"]));
    expect(f.json[0].sync.state).toBe("idle");
  });

  it("fetches previews (plain, html-only, latin1 quoted-printable)", async () => {
    const snip = (s: string) => db.prepare("SELECT snippet FROM messages WHERE id = ?").pluck().get(ids[s]) as string | null;
    await until(() => snip("Invoice"), "previews");
    expect(snip("Lunch?")).toBe("Fancy lunch on Friday?");
    expect(snip("Weekly digest")).toBe("Top stories this week");
    expect(snip("Invoice")).toBe("Café invoice attached.");
  });

  it("picks up new mail via IDLE", async () => {
    await admin.append("INBOX", mail({ from: "Carol <carol@test>", subject: "Just arrived", body: "hi" }));
    await until(async () => (await api("GET", "/api/inbox")).json.items.some((i: any) => i.subject === "Just arrived"), "IDLE new mail");
  });

  it("reconnects after the connection drops and catches up", async () => {
    const acc = sync.get(1)!;
    (acc as unknown as { watcher: ImapFlow }).watcher.close(); // simulate the server hanging up
    await admin.append("INBOX", mail({ from: "Dave <dave@test>", subject: "While offline", body: "hi" }));
    await until(async () => (await api("GET", "/api/inbox")).json.items.some((i: any) => i.subject === "While offline"), "reconnect", 15_000);
    expect(acc.state).toBe("idle");
  });

  it("mirrors flag changes and deletions made elsewhere", async () => {
    await admin.mailboxOpen("INBOX");
    const uidOf = async (subject: string) => (await admin.search({ subject }, { uid: true }))![0]!;
    await admin.messageFlagsAdd(String(await uidOf("Lunch?")), ["\\Seen"], { uid: true });
    await until(() => db.prepare("SELECT seen FROM messages WHERE id = ?").pluck().get(ids["Lunch?"]) === 1, "seen flag");

    await admin.messageDelete(String(await uidOf("Old but unread")), { uid: true });
    await until(() => !db.prepare("SELECT 1 FROM messages WHERE id = ?").get(ids["Old but unread"]), "expunge");
  });

  it("marks read/unread on the server", async () => {
    expect((await api("POST", `/api/messages/${ids["Invoice"]}/seen`, { seen: true })).status).toBe(200);
    const [m] = await admin.fetchAll(String((await admin.search({ subject: "Invoice" }, { uid: true }))![0]), { flags: true }, { uid: true });
    expect(m!.flags!.has("\\Seen")).toBe(true);
    await api("POST", `/api/messages/${ids["Invoice"]}/seen`, { seen: false });
    expect((await api("GET", "/api/inbox")).json.items.some((i: any) => i.subject === "Invoice")).toBe(true);
  });

  it("downloads full bodies on open", async () => {
    const html = await api("GET", `/api/messages/${ids["Weekly digest"]}`);
    expect(html.json.bodyHtml).toContain("<b>this week</b>");
    expect(html.json.bodyText).toContain("Top");
    const inv = await api("GET", `/api/messages/${ids["Invoice"]}`);
    expect(inv.json.bodyText).toContain("Café invoice attached.");
  });

  it("archives (creates Archive when the server has none)", async () => {
    expect((await api("POST", `/api/messages/${ids["Invoice"]}/archive`)).status).toBe(200);
    expect((await api("GET", "/api/inbox?all=1")).json.items.some((i: any) => i.subject === "Invoice")).toBe(false);
    const st = await admin.status("Archive", { messages: true });
    expect(st && st.messages).toBe(1);
  });

  it("searches the server, including folders it hasn't synced", async () => {
    await admin.append("Archive", mail({ from: "Erin <erin@test>", subject: "Quarterly report", body: "The zebra numbers are in." }), ["\\Seen"]);
    const ids = await sync.get(1)!.searchServer({ text: "zebra", limit: 10 });
    expect(ids).toHaveLength(1);
    const row = db.prepare("SELECT subject FROM messages WHERE id = ?").get(ids[0]) as { subject: string };
    expect(row.subject).toBe("Quarterly report");
    const byFrom = await sync.get(1)!.searchServer({ from: "carol@test", limit: 10 });
    expect(byFrom).toHaveLength(1);
  });

  it("syncs other folders on open", async () => {
    const folders = (await api("GET", "/api/folders")).json[0].folders;
    const sent = folders.find((f: any) => f.path === "Sent");
    const res = await api("GET", `/api/folders/${sent.id}/messages`);
    expect(res.json.items.map((i: any) => i.subject).sort()).toEqual(["Sent 1", "Sent 2", "Sent 3"]);
  });

  it("moves a message to another folder of the same account (drag and drop)", async () => {
    const folders = (await api("GET", "/api/folders")).json[0].folders;
    const sent = folders.find((f: any) => f.path === "Sent");
    expect((await api("POST", `/api/messages/${ids["Lunch?"]}/move`, { folderId: 999999 })).status).toBe(400);
    const drafts = folders.find((f: any) => f.specialUse === "\\Drafts");
    if (drafts) expect((await api("POST", `/api/messages/${ids["Lunch?"]}/move`, { folderId: drafts.id })).status).toBe(400);
    const r = await api("POST", `/api/messages/${ids["Lunch?"]}/move`, { folderId: sent.id });
    expect(r).toMatchObject({ status: 200, json: { ok: true, folder: "Sent" } });
    expect((await api("GET", "/api/inbox?all=1")).json.items.some((i: any) => i.subject === "Lunch?")).toBe(false);
    await admin.mailboxOpen("INBOX");
    expect((await admin.status("Sent", { messages: true })).messages).toBe(4);
    await until(async () => (await api("GET", `/api/folders/${sent.id}/messages`)).json.items.some((i: any) => i.subject === "Lunch?"), "moved message listed in Sent");
  });
  it("moves and archives several messages in one go (multi-select)", async () => {
    for (const n of [1, 2, 3, 4]) await admin.append("INBOX", mail({ from: "Batch <batch@test>", subject: `Batch ${n}`, body: "b" }));
    const find = async () => (await api("GET", "/api/inbox?all=1&limit=200")).json.items.filter((i: any) => i.subject.startsWith("Batch "));
    await until(async () => (await find()).length === 4, "batch messages synced");
    const batch = await find();
    const id = (n: number) => batch.find((i: any) => i.subject === `Batch ${n}`).id;
    const sent = (await api("GET", "/api/folders")).json[0].folders.find((f: any) => f.path === "Sent");
    expect((await api("POST", "/api/messages/move", { ids: [id(1), id(2)], folderId: 999999 })).status).toBe(400);
    const mv = await api("POST", "/api/messages/move", { ids: [id(1), id(2)], folderId: sent.id });
    expect(mv).toMatchObject({ status: 200, json: { ok: true, moved: 2, folder: "Sent" } });
    const ar = await api("POST", "/api/messages/archive", { ids: [id(3), id(4)] });
    expect(ar).toMatchObject({ status: 200, json: { ok: true, archived: 2, failed: [] } });
    expect(await find()).toHaveLength(0);
    await admin.mailboxOpen("INBOX");
    expect((await admin.status("Sent", { messages: true })).messages).toBe(6); // 3 seeded + Lunch? + 2
    expect((await admin.status("Archive", { messages: true })).messages).toBe(4); // Invoice + Quarterly report + 2
  });
});
