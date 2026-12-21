import { beforeEach, describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { openDb, type DB } from "../src/db.js";
import { createVault } from "../src/crypto.js";
import { createApp } from "../src/app.js";
import { MailStore, type MessageInsert } from "../src/mail/store.js";
import { AiSettings } from "../src/ai/settings.js";
import { TriageService } from "../src/ai/triage.js";
import { AskTurns, MAX_BODY_CHARS, emailBlock, toMessages, type Asker, type AskTurn, type EmailForAsk } from "../src/ai/ask.js";
import type { SyncControl } from "../src/mail/sync-manager.js";

const vault = createVault(randomBytes(32));
const TOKEN = "t".repeat(40);
const noSync: SyncControl = { add() {}, async remove() {}, get: () => undefined, status: () => [], subscribe: () => () => {}, notify() {} };
let db: DB, store: MailStore, settings: AiSettings;
let calls: Array<{ key: string; email: EmailForAsk; turns: AskTurn[] }>;
let behaviour: "answer" | "refuse" | "fail";

const fakeAsker = (key: string): Asker => ({
  async ask(email, turns, onText) {
    calls.push({ key, email, turns });
    if (behaviour === "fail") throw new Error("boom");
    onText("Hello ");
    onText("there.");
    return { content: [{ type: "text", text: "Hello there." }], refused: behaviour === "refuse", truncated: false };
  },
});

function seed(accountId = 1, opts: { fetched?: boolean } = {}) {
  const folder = store.folder(accountId, "INBOX")!;
  const uid = Math.floor(Math.random() * 1e6);
  const row: MessageInsert = {
    accountId, folderId: folder.id, uid, messageId: null, threadId: null, fromName: "Ann", fromAddr: "ann@shop.io", toAddrs: "me@x.io",
    subject: "Your order", date: "2026-12-20T10:00:00Z", internalDate: null, seen: false, flagged: false, hasAttachments: false,
    listUnsubscribe: null, textPart: "1", htmlPart: null,
  };
  store.upsertMessages([row]);
  const id = db.prepare("SELECT id FROM messages WHERE folder_id = ? AND uid = ?").pluck().get(folder.id, uid) as number;
  if (opts.fetched !== false)
    store.setBody(id, null, "<p>Order <b>#123</b> ships Friday.</p>", {
      cc: "bob@x.io",
      attachments: [
        { part: "2", filename: "invoice.pdf", mime: "application/pdf", size: 10, inline: false },
        { part: "3", filename: "logo.png", mime: "image/png", size: 10, inline: true },
      ] as never,
    });
  return id;
}

const app = () =>
  createApp({ backgroundFetch: null, db, vault, ownerToken: TOKEN, testImap: async () => ({ ok: true, folders: [] }), sync: noSync, ai: { settings, triage: new TriageService(db, settings, () => {}, () => {}), asker: fakeAsker } });
const ask = (id: number, turns: unknown) =>
  app().request(`/api/messages/${id}/ask`, { method: "POST", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, body: JSON.stringify({ turns }) });
const lines = async (res: Response) => (await res.text()).trim().split("\n").map((l) => JSON.parse(l));

beforeEach(() => {
  db = openDb(":memory:");
  store = new MailStore(db, vault);
  settings = new AiSettings(db, vault);
  for (const n of [1, 2]) {
    db.prepare("INSERT INTO accounts (name, email, imap_host, imap_port, username, password_enc) VALUES (?, ?, 'h', 993, 'u', ?)").run(`A${n}`, `a${n}@x.io`, vault.encrypt("p"));
    store.syncFolderList(n, [{ path: "INBOX", name: "INBOX", flags: new Set() }]);
  }
  calls = [];
  behaviour = "answer";
});

describe("POST /api/messages/:id/ask", () => {
  it("refuses without an Anthropic key", async () => {
    const res = await ask(seed(), [{ role: "user", content: "Hi?" }]);
    expect(res.status).toBe(403);
    expect(calls).toHaveLength(0);
  });

  it("works with only the Anthropic key: 'Sort new mail with AI' can stay off", async () => {
    settings.update({ claudeKey: "sk-ant-1" });
    const res = await ask(seed(), [{ role: "user", content: "When does it ship?" }]);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/x-ndjson");
    expect(await lines(res)).toEqual([
      { type: "text", text: "Hello " },
      { type: "text", text: "there." },
      { type: "done", content: [{ type: "text", text: "Hello there." }], refused: false, truncated: false },
    ]);
    expect(calls[0]!.key).toBe("sk-ant-1");
    expect(calls[0]!.email).toMatchObject({ from: "Ann <ann@shop.io>", to: "me@x.io", cc: "bob@x.io", subject: "Your order", attachments: ["invoice.pdf"] });
    expect(calls[0]!.email.body).toContain("#123");
    expect(calls[0]!.email.body).not.toContain("<b>");
  });

  it("never sends mail from an account excluded from AI", async () => {
    settings.update({ claudeKey: "sk-ant-1", excludedAccounts: [2] });
    const res = await ask(seed(2), [{ role: "user", content: "Hi?" }]);
    expect(res.status).toBe(403);
    expect(calls).toHaveLength(0);
  });

  it("checks the conversation's shape", async () => {
    settings.update({ claudeKey: "sk-ant-1" });
    const id = seed();
    expect((await ask(id, [])).status).toBe(400);
    expect((await ask(id, [{ role: "assistant", content: [] }])).status).toBe(400);
    expect((await ask(id, [{ role: "user", content: "a" }, { role: "assistant", content: [{ type: "text", text: "b" }] }])).status).toBe(400);
    expect((await ask(id, [{ role: "user", content: "   " }])).status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it("404s an unknown message and 409s an unfetched body when the account isn't syncing", async () => {
    settings.update({ claudeKey: "sk-ant-1" });
    expect((await ask(999, [{ role: "user", content: "Hi?" }])).status).toBe(404);
    expect((await ask(seed(1, { fetched: false }), [{ role: "user", content: "Hi?" }])).status).toBe(409);
  });

  it("reports refusals and errors in the stream", async () => {
    settings.update({ claudeKey: "sk-ant-1" });
    const id = seed();
    behaviour = "refuse";
    expect((await lines(await ask(id, [{ role: "user", content: "Hi?" }]))).at(-1)).toMatchObject({ type: "done", refused: true });
    behaviour = "fail";
    expect(await lines(await ask(id, [{ role: "user", content: "Hi?" }]))).toEqual([{ type: "error", error: "boom" }]);
  });
});

describe("ask prompt", () => {
  const email: EmailForAsk = { from: "Ann <a@b>", to: "me@x", cc: null, subject: null, date: null, attachments: [], body: "Hello" };

  it("puts the email in front of the first question only, the same way every time", () => {
    const turns = AskTurns.parse([
      { role: "user", content: "One?" },
      { role: "assistant", content: [{ type: "thinking", thinking: "", signature: "s" }, { type: "text", text: "Yes." }] },
      { role: "user", content: "Two?" },
    ]);
    const msgs = toMessages(email, turns);
    expect(msgs[0]).toEqual({ role: "user", content: [{ type: "text", text: emailBlock(email) }, { type: "text", text: "One?" }] });
    // Claude's blocks go back unchanged, thinking signatures included.
    expect(msgs[1]).toEqual({ role: "assistant", content: [{ type: "thinking", thinking: "", signature: "s" }, { type: "text", text: "Yes." }] });
    expect(msgs[2]).toEqual({ role: "user", content: "Two?" });
    expect(toMessages(email, turns)).toEqual(msgs);
  });

  it("labels the email as data and cuts very long bodies", () => {
    expect(emailBlock(email)).toBe("<email>\nFrom: Ann <a@b>\nTo: me@x\nSubject: (none)\n\nHello\n</email>");
    const long = emailBlock({ ...email, body: "x".repeat(MAX_BODY_CHARS + 5) });
    expect(long).toContain("[cut: 5 more characters]");
    expect(long.length).toBeLessThan(MAX_BODY_CHARS + 200);
  });
});
