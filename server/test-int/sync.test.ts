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

  it("lists attachments, embeds inline images and downloads parts safely", async () => {
    const png = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a5a20000000049454e44ae426082", "hex");
    const pdf = Buffer.from("%PDF-1.4\n% demo invoice\n%%EOF\n");
    const b64 = (b: Buffer) => b.toString("base64").replace(/.{76}/g, "$&\r\n");
    const body = [
      "--mix", 'Content-Type: multipart/related; boundary="rel"', "",
      "--rel", "Content-Type: text/html; charset=utf-8", "", '<p>Invoice attached.</p><img src="cid:logo@test">',
      "--rel", "Content-Type: image/png; name=logo.png", "Content-ID: <logo@test>", "Content-Disposition: inline", "Content-Transfer-Encoding: base64", "", b64(png),
      "--rel--",
      "--mix", "Content-Type: application/pdf; name=x.pdf", 'Content-Disposition: attachment; filename="=?UTF-8?Q?Rechnung_M=C3=A4rz.pdf?="', "Content-Transfer-Encoding: base64", "", b64(pdf),
      "--mix", "Content-Type: text/html; name=page.html", 'Content-Disposition: attachment; filename="page.html"', "", "<script>alert(1)</script>",
      "--mix--", "",
    ].join("\r\n");
    await admin.append("INBOX", mail({ from: "Billing <billing@test>", subject: "Invoice with attachments", body, contentType: 'multipart/mixed; boundary="mix"' }));
    const find = async () => (await api("GET", "/api/inbox?all=1&limit=200")).json.items.find((i: any) => i.subject === "Invoice with attachments");
    const item = await until(find, "attachment message synced");
    expect(item.hasAttachments).toBe(true);

    const msg = (await api("GET", `/api/messages/${item.id}`)).json;
    expect(msg.attachments).toEqual([
      { part: "2", filename: "Rechnung März.pdf", mime: "application/pdf", size: expect.any(Number) },
      { part: "3", filename: "page.html", mime: "text/html", size: expect.any(Number) },
    ]);
    expect(msg.bodyHtml).toContain(`data:image/png;base64,${png.toString("base64")}`);
    expect(msg.bodyHtml).not.toContain("cid:");

    const get = (path: string) => app.request(path, { headers: { authorization: `Bearer ${TOKEN}` } });
    const dl = await get(`/api/messages/${item.id}/attachments/2`);
    expect(dl.status).toBe(200);
    expect(Buffer.from(await dl.arrayBuffer()).equals(pdf)).toBe(true);
    expect(dl.headers.get("content-disposition")).toBe(`attachment; filename="Rechnung M_rz.pdf"; filename*=UTF-8''${encodeURIComponent("Rechnung März.pdf")}`);
    const preview = await get(`/api/messages/${item.id}/attachments/2?inline=1`);
    expect(preview.headers.get("content-type")).toBe("application/pdf");
    expect(preview.headers.get("content-disposition")).toMatch(/^inline;/);
    // An HTML attachment is never served as HTML, even when asked to preview it.
    const page = await get(`/api/messages/${item.id}/attachments/3?inline=1`);
    expect(page.headers.get("content-type")).toBe("application/octet-stream");
    expect(page.headers.get("content-disposition")).toMatch(/^attachment;/);
    expect(page.headers.get("content-security-policy")).toContain("sandbox");
    expect(page.headers.get("x-content-type-options")).toBe("nosniff");
    expect((await get(`/api/messages/${item.id}/attachments/9`)).status).toBe(404);
  });

  it("blocks a sender across the account: existing inbox mail and new mail go to Junk", async () => {
    await admin.append("INBOX", mail({ from: "Deals <deals+winter@spammy.test>", subject: "Block me 1", body: "x" }));
    await admin.append("INBOX", mail({ from: "Deals <deals@spammy.test>", subject: "Block me 2", body: "x" }));
    await admin.append("INBOX", mail({ from: "Friend <friend@spammy.test>", subject: "Keep me", body: "x" }));
    const inbox = async () => (await api("GET", "/api/inbox?all=1&limit=200")).json.items.map((i: any) => i.subject);
    await until(async () => (await inbox()).includes("Block me 2"), "seed synced");
    const preview = await api("GET", "/api/blocklist/preview?sender=Deals%20%3Cdeals%2Bx%40spammy.test%3E&kind=address");
    expect(preview.json).toMatchObject({ pattern: "deals@spammy.test", existing: 2, sharedProvider: false });
    const r = await api("POST", "/api/blocklist", { sender: "deals@spammy.test", kind: "address", action: "junk", moveExisting: true });
    expect(r.status).toBe(201);
    expect(r.json.moved).toBe(2);
    const now = await inbox();
    expect(now).not.toContain("Block me 1");
    expect(now).toContain("Keep me");
    // New mail from the blocked sender is hidden and moved by itself.
    await admin.append("INBOX", mail({ from: "deals@spammy.test", subject: "Block me 3", body: "x" }));
    await admin.mailboxOpen("Sent");
    await until(async () => (await admin.status("Junk", { messages: true })).messages === 3, "new blocked mail moved to Junk");
    expect(await inbox()).not.toContain("Block me 3");
    expect((await admin.status("INBOX", { messages: true, unseen: true })).messages).toBeGreaterThan(0);
    const list = (await api("GET", "/api/blocklist")).json.entries;
    expect(list[0]).toMatchObject({ pattern: "deals@spammy.test", hits: 3 });
    expect((await api("DELETE", `/api/blocklist/${list[0].id}`)).status).toBe(200);
  });

  it("blocking to Trash also clears the sender's mail out of Spam", async () => {
    await admin.mailboxCreate("Junk").catch(() => {});
    await admin.append("Junk", mail({ from: "Pharma <pills@spamhaus-like.test>", subject: "Spam to trash 1", body: "x" }));
    await admin.append("Junk", mail({ from: "Pharma <pills@spamhaus-like.test>", subject: "Spam to trash 2", body: "x" }));
    await admin.append("Junk", mail({ from: "Other <other@spamhaus-like.test>", subject: "Other spam", body: "x" }));
    await api("POST", "/api/accounts/1/sync");
    const preview = (await api("GET", "/api/blocklist/preview?sender=pills%40spamhaus-like.test&kind=address")).json;
    expect(preview).toMatchObject({ existing: 0, existingJunk: 2 });
    const r = await api("POST", "/api/blocklist", { sender: "pills@spamhaus-like.test", kind: "address", action: "trash", moveExisting: true });
    expect(r.json.moved).toBe(2);
    await admin.mailboxOpen("INBOX");
    expect((await admin.status("Junk", { messages: true })).messages).toBe(4); // 3 from the earlier block test + "Other spam"
    const trash = await admin.mailboxOpen("Trash");
    const subjects = (await admin.fetchAll("1:*", { envelope: true })).map((m) => m.envelope?.subject);
    expect(subjects).toEqual(expect.arrayContaining(["Spam to trash 1", "Spam to trash 2"]));
    expect(trash.exists).toBeGreaterThanOrEqual(2);
    await admin.mailboxOpen("INBOX");
  });
});
