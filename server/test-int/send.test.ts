// Sending end to end: Mailpit (SMTP sink with an API) + Dovecot (IMAP Sent folder and flags).
//   podman run -d --name ui-mailpit --network ui-test -e MP_SMTP_AUTH_ACCEPT_ANY=1 -e MP_SMTP_AUTH_ALLOW_INSECURE=1 docker.io/axllent/mailpit
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { ImapFlow } from "imapflow";
import { openDb, type DB } from "../src/db.js";
import { createVault } from "../src/crypto.js";
import { createApp } from "../src/app.js";
import { MailStore } from "../src/mail/store.js";
import { SyncManager } from "../src/mail/sync-manager.js";
import { DraftService } from "../src/mail/drafts.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const IMAP = process.env.IMAP_TEST_HOST ?? "ui-dovecot";
const SMTP = process.env.SMTP_TEST_HOST ?? "ui-mailpit";
const MAILPIT = `http://${SMTP}:8025`;
const USER = `sender${Date.now()}`;
const TOKEN = "t".repeat(40);
const extras = { tls: { rejectUnauthorized: false } };
let db: DB, sync: SyncManager, admin: ImapFlow, app: ReturnType<typeof createApp>, drafts: DraftService;

const api = async (method: string, path: string, body?: unknown) => {
  const r = await app.request(path, { method, headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: (await r.json().catch(() => null)) as any };
};

beforeAll(async () => {
  await fetch(`${MAILPIT}/api/v1/messages`, { method: "DELETE" });
  admin = new ImapFlow({ host: IMAP, port: 31143, secure: false, auth: { user: USER, pass: "pass" }, logger: false, ...extras });
  await admin.connect();
  await admin.append("INBOX", [
    "From: Alice <alice@example.com>", `To: ${USER}@example.com`, "Cc: Bob <bob@example.com>", "Subject: Lunch?",
    `Date: ${new Date().toUTCString()}`, "Message-ID: <lunch-1@example.com>", "References: <root@example.com>",
    "Content-Type: text/plain; charset=utf-8", "", "Fancy lunch on Friday?",
  ].join("\r\n"));
  db = openDb(":memory:");
  const vault = createVault(randomBytes(32));
  const store = new MailStore(db, vault);
  sync = new SyncManager(store, { clientExtras: extras, workerIdleMs: 2_000 });
  drafts = new DraftService(db, store, sync);
  db.prepare(`INSERT INTO accounts (name, email, imap_host, imap_port, imap_secure, username, password_enc, smtp_host, smtp_port, smtp_secure, from_name)
    VALUES ('Test', ?, ?, 31143, 0, ?, ?, ?, 1025, 0, 'Sam Test')`).run(`${USER}@example.com`, IMAP, USER, vault.encrypt("pass"), SMTP);
  app = createApp({ backgroundFetch: null, db, vault, ownerToken: TOKEN, testImap: async () => ({ ok: true, folders: [] }), sync, drafts });
  sync.add(1);
  await sync.get(1)!.whenReady();
});

afterAll(async () => {
  drafts?.stop();
  await sync?.stopAll();
  await admin?.logout();
});

describe("sending", () => {
  it("verifies the SMTP login without sending", async () => {
    expect((await api("POST", "/api/accounts/1/smtp-test")).json).toEqual({ ok: true });
  });

  it("reply-all: delivered with threading headers, Bcc hidden, saved to Sent, original flagged answered", async () => {
    const msg = db.prepare("SELECT id FROM messages WHERE subject = 'Lunch?'").get() as { id: number };
    const d = (await api("GET", `/api/messages/${msg.id}/draft?mode=replyAll`)).json;
    expect(d.to).toEqual(["Alice <alice@example.com>"]);
    expect(d.cc).toEqual(["Bob <bob@example.com>"]);

    const sent = await api("POST", "/api/send", {
      accountId: 1, to: d.to, cc: d.cc, bcc: ["boss@example.com"], subject: d.subject, text: `Friday works!${d.text}`,
      replyTo: { messageId: msg.id, mode: "replyAll" },
    });
    expect(sent.status).toBe(200);
    expect(sent.json).toMatchObject({ ok: true, savedToSent: true });
    expect(sent.json.accepted.sort()).toEqual(["alice@example.com", "bob@example.com", "boss@example.com"]);

    // Delivered message, as Mailpit saw it.
    const list = await (await fetch(`${MAILPIT}/api/v1/messages`)).json();
    expect(list.messages).toHaveLength(1);
    const m = await (await fetch(`${MAILPIT}/api/v1/message/${list.messages[0].ID}`)).json();
    expect(m.Subject).toBe("Re: Lunch?");
    expect(m.From).toMatchObject({ Name: "Sam Test", Address: `${USER}@example.com` });
    expect(m.Bcc.map((x: any) => x.Address)).toEqual(["boss@example.com"]); // envelope only
    const headers = await (await fetch(`${MAILPIT}/api/v1/message/${list.messages[0].ID}/headers`)).json();
    expect(headers["In-Reply-To"]).toEqual(["<lunch-1@example.com>"]);
    expect(headers["References"][0]).toBe("<root@example.com> <lunch-1@example.com>");
    // (Mailpit itself prepends a Bcc header from the envelope, so check our own copy in Sent instead, below.)
    expect(m.Text).toContain("Friday works!");
    expect(m.Text).toContain("> Fancy lunch on Friday?");

    // Copy in Sent, marked read; original marked answered.
    const sentBox = await admin.mailboxOpen("Sent");
    expect(sentBox.exists).toBe(1);
    const [copy] = await admin.fetchAll("1", { envelope: true, flags: true, source: true });
    expect(copy!.envelope!.subject).toBe("Re: Lunch?");
    expect(copy!.flags!.has("\\Seen")).toBe(true);
    // Our Sent copy keeps the Bcc (so you can see whom you Bcc'd); the delivered message never has it (see compose.test.ts).
    const sentHeaders = copy!.source!.toString().split(/\r?\n\r?\n/)[0]!;
    expect(sentHeaders).toMatch(/^bcc: boss@example\.com$/im);
    expect(sent.json.messageId).toBe(copy!.envelope!.messageId);
    const sentRow = db.prepare("SELECT id FROM messages WHERE message_id = ?").get(sent.json.messageId) as { id: number } | undefined;
    if (sentRow) expect((await api("GET", `/api/messages/${sentRow.id}`)).json.bcc).toBe("boss@example.com");
    await admin.mailboxOpen("INBOX");
    for (let i = 0; i < 20; i++) {
      const [orig] = await admin.fetchAll("1", { flags: true });
      if (orig!.flags!.has("\\Answered")) break;
      await new Promise((r) => setTimeout(r, 200));
    }
    const [orig] = await admin.fetchAll("1", { flags: true });
    expect(orig!.flags!.has("\\Answered")).toBe(true);
  });

  it("rejects bad recipients and empty recipient lists", async () => {
    expect((await api("POST", "/api/send", { accountId: 1, to: ["not an address"], text: "x" })).status).toBe(400);
    expect((await api("POST", "/api/send", { accountId: 1, to: [], text: "x" })).status).toBe(400);
  });

  it("drafts: save to the Drafts folder, update, reopen, then send (removed from Drafts)", async () => {
    await fetch(`${MAILPIT}/api/v1/messages`, { method: "DELETE" });
    const lunch = db.prepare("SELECT id FROM messages WHERE subject = 'Lunch?'").get() as { id: number };
    const first = await api("POST", "/api/drafts", { accountId: 1, to: ["Alice <alice@example.com>"], bcc: ["boss@example.com"], subject: "Re: Lunch?", text: "Draft v1", replyTo: { messageId: lunch.id, mode: "reply" } });
    expect(first.status).toBe(201);
    // Local-first: listed immediately, before the IMAP copy exists.
    const instant = await api("GET", "/api/drafts?refresh=0");
    expect(instant.json.items).toMatchObject([{ id: first.json.draftId, subject: "Re: Lunch?", draftStatus: "pending" }]);
    await drafts.idle();
    const box = await admin.mailboxOpen("Drafts");
    expect(box.exists).toBe(1);
    const [d1] = await admin.fetchAll("1", { flags: true });
    expect(d1!.flags!.has("\\Draft")).toBe(true);

    // Update: new copy saved, old one deleted.
    const second = await api("POST", "/api/drafts", { accountId: 1, to: ["Alice <alice@example.com>"], bcc: ["boss@example.com"], subject: "Re: Lunch?", text: "Draft v2", draftId: first.json.draftId, replyTo: { messageId: lunch.id, mode: "reply" } });
    expect(second.status).toBe(201);
    expect(second.json.draftId).toBe(first.json.draftId); // same local draft, new server copy
    await drafts.idle();
    await admin.mailboxOpen("INBOX");
    expect((await admin.status("Drafts", { messages: true })).messages).toBe(1);

    const list = await api("GET", "/api/drafts");
    expect(list.json.items).toMatchObject([{ subject: "Re: Lunch?", draftStatus: "synced" }]);

    const opened = await api("GET", `/api/drafts/${second.json.draftId}`);
    expect(opened.json).toMatchObject({ to: ["Alice <alice@example.com>"], bcc: ["boss@example.com"], subject: "Re: Lunch?", text: "Draft v2", inReplyTo: "<lunch-1@example.com>" });

    const sent = await api("POST", "/api/send", { accountId: 1, to: opened.json.to, bcc: opened.json.bcc, subject: opened.json.subject, text: opened.json.text, draftId: second.json.draftId, inReplyTo: opened.json.inReplyTo, references: opened.json.references });
    expect(sent.status).toBe(200);
    const delivered = await (await fetch(`${MAILPIT}/api/v1/messages`)).json();
    expect(delivered.messages).toHaveLength(1);
    const headers = await (await fetch(`${MAILPIT}/api/v1/message/${delivered.messages[0].ID}/headers`)).json();
    expect(headers["In-Reply-To"]).toEqual(["<lunch-1@example.com>"]);
    expect((await api("GET", "/api/drafts?refresh=0")).json.items).toHaveLength(0); // gone at once
    await drafts.idle();
    await admin.mailboxOpen("INBOX"); // STATUS on the currently selected mailbox can return a cached count
    for (let i = 0; i < 20 && (await admin.status("Drafts", { messages: true })).messages; i++) await new Promise((r) => setTimeout(r, 150));
    expect((await admin.status("Drafts", { messages: true })).messages).toBe(0);
  });

  it("MCP create_draft writes a draft and never sends", async () => {
    await fetch(`${MAILPIT}/api/v1/messages`, { method: "DELETE" });
    const client = new Client({ name: "t", version: "1" });
    await client.connect(new StreamableHTTPClientTransport(new URL("http://hub.local/mcp"), {
      fetch: (url, init) => app.request(String(url), init as RequestInit) as Promise<Response>,
      requestInit: { headers: { authorization: `Bearer ${TOKEN}` } },
    }));
    const r = await client.callTool({ name: "create_draft", arguments: { account: `${USER}@example.com`, to: ["Acme Energy <help@example.com>"], subject: "Account termination", body: "Please close my account effective 20 October." } });
    expect(r.isError).toBeFalsy();
    const out = JSON.parse((r.content as Array<{ text: string }>)[0]!.text);
    expect(out).toMatchObject({ ok: true, from: `${USER}@example.com`, subject: "Account termination" });
    await drafts.idle();
    await admin.mailboxOpen("INBOX");
    expect((await admin.status("Drafts", { messages: true })).messages).toBe(1);
    expect((await (await fetch(`${MAILPIT}/api/v1/messages`)).json()).messages).toHaveLength(0); // nothing sent
    const bad = await client.callTool({ name: "create_draft", arguments: { account: "nobody@example.com", to: ["a@b.co"], subject: "x", body: "y" } });
    expect(bad.isError).toBe(true);
    await client.close();
  });
});
