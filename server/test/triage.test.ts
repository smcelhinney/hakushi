import { beforeEach, describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { openDb, type DB } from "../src/db.js";
import { createVault } from "../src/crypto.js";
import { createApp } from "../src/app.js";
import { MailStore, type MessageInsert } from "../src/mail/store.js";
import { AiSettings } from "../src/ai/settings.js";
import { TriageService } from "../src/ai/triage.js";
import { JevClient, JEV_MODEL } from "../src/ai/jev.js";
import type { ClaudeSummariser } from "../src/ai/claude.js";
import type { SyncControl } from "../src/mail/sync-manager.js";

const vault = createVault(randomBytes(32));
let db: DB;
let settings: AiSettings;
let store: MailStore;
let jevCalls: Array<{ url: string; init: RequestInit }>;
let summarised: string[];

// Fake Jev: decides from the subject line.
const fakeFetch = (async (url: string, init: RequestInit) => {
  jevCalls.push({ url, init });
  const { state } = JSON.parse(init.body as string);
  const s: string = state.subject;
  const category = s.includes("Lunch") ? "people" : s.includes("Digest") ? "newsletter" : s.includes("Hotel") ? "booking" : "notification";
  return new Response(
    JSON.stringify({
      model: JEV_MODEL,
      answers: {
        spam: { type: "noul", noul: s.includes("WIN") ? 0.97 : 0.02 },
        category: { type: "choice", choice: category, confidence: 0.9, probabilities: {} },
        needs_reply: { type: "noul", noul: s.includes("Lunch") ? 0.9 : 0.1 },
      },
      usage: { input_tokens: 100, output_tokens: 0 },
    }),
    { status: 200 },
  );
}) as unknown as typeof fetch;

const fakeClaude = (() => ({
  summarise: async (e: { subject: string | null }) => {
    summarised.push(e.subject ?? "");
    return { summary: `Summary of ${e.subject}`, mentioned_date: e.subject?.includes("Hotel") ? "2026-12-19" : null };
  },
})) as unknown as (k: string, m: string) => ClaudeSummariser;

function service(changed: number[] = []) {
  return new TriageService(db, settings, (id) => changed.push(id), () => {}, {
    jev: (k) => new JevClient(k, { fetch: fakeFetch, maxRetries: 0 }),
    claude: fakeClaude as never,
  });
}

function seed(subject: string, accountId = 1, uid = Math.floor(Math.random() * 1e6)) {
  const folder = store.folder(accountId, "INBOX")!;
  const row: MessageInsert = {
    accountId, folderId: folder.id, uid, messageId: null, threadId: null, fromName: "X", fromAddr: "x@y.z", toAddrs: null,
    subject, date: new Date().toISOString(), internalDate: null, seen: false, flagged: false, hasAttachments: false,
    listUnsubscribe: null, textPart: "1", htmlPart: null,
  };
  store.upsertMessages([row]);
  const id = db.prepare("SELECT id FROM messages WHERE folder_id = ? AND uid = ?").pluck().get(folder.id, uid) as number;
  store.setPreview(id, `Body of ${subject}`, `Body of ${subject}`);
  return id;
}

const waitIdle = async (t: TriageService) => {
  for (let i = 0; i < 100 && (t as unknown as { running: boolean }).running; i++) await new Promise((r) => setTimeout(r, 10));
};

beforeEach(() => {
  db = openDb(":memory:");
  store = new MailStore(db, vault);
  settings = new AiSettings(db, vault);
  for (const n of [1, 2]) {
    db.prepare("INSERT INTO accounts (name, email, imap_host, imap_port, username, password_enc) VALUES (?, ?, 'h', 993, 'u', ?)").run(`A${n}`, `a${n}@x.io`, vault.encrypt("p"));
    store.syncFolderList(n, [{ path: "INBOX", name: "INBOX", flags: new Set() }]);
  }
  jevCalls = [];
  summarised = [];
});

describe("triage", () => {
  it("does nothing until enabled with a Jev key", async () => {
    seed("Lunch on Friday?");
    const t = service();
    t.kick();
    await waitIdle(t);
    expect(jevCalls).toHaveLength(0);
  });

  it("classifies, summarises only what's worth it, and flags spam", async () => {
    settings.update({ enabled: true, jevKey: "jev-key", claudeKey: "claude-key" });
    const lunch = seed("Lunch on Friday?");
    const digest = seed("Weekly Digest");
    const hotel = seed("Hotel booking confirmed");
    const spam = seed("YOU WIN a prize");
    const changed: number[] = [];
    const t = service(changed);
    t.kick();
    await waitIdle(t);

    const tri = (id: number) => db.prepare("SELECT * FROM triage WHERE message_id = ?").get(id) as Record<string, unknown>;
    expect(tri(lunch)).toMatchObject({ category: "people", needs_reply: 1, is_spam: 0, summary: "Summary of Lunch on Friday?" });
    expect(tri(digest)).toMatchObject({ category: "newsletter", needs_reply: 0, summary: null });
    expect(tri(hotel)).toMatchObject({ category: "booking", summary: "Summary of Hotel booking confirmed", mentioned_date: "2026-12-19" });
    expect(tri(spam)).toMatchObject({ is_spam: 1 });
    expect(summarised.sort()).toEqual(["Hotel booking confirmed", "Lunch on Friday?"]);
    expect(changed.length).toBe(4);
    expect(t.stats()).toMatchObject({ triaged: 4, pending: 0 });
  });

  it("sends Jev the pinned model, bearer key and three questions in one request", async () => {
    settings.update({ enabled: true, jevKey: "jev-key" });
    seed("Lunch on Friday?");
    const t = service();
    t.kick();
    await waitIdle(t);
    expect(jevCalls).toHaveLength(1);
    const { url, init } = jevCalls[0]!;
    expect(url).toBe("https://api.typesafe.ai/v1/systemone");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer jev-key");
    const body = JSON.parse(init.body as string);
    expect(body.model).toBe(JEV_MODEL);
    expect(Object.keys(body.questions).sort()).toEqual(["category", "needs_reply", "spam"]);
    expect(body.state).toMatchObject({ subject: "Lunch on Friday?", body: "Body of Lunch on Friday?" });
  });

  it("skips excluded accounts and works without a Claude key", async () => {
    settings.update({ enabled: true, jevKey: "k", excludedAccounts: [2] });
    const a = seed("Lunch on Friday?", 1);
    const b = seed("Lunch on Friday?", 2);
    const t = service();
    t.kick();
    await waitIdle(t);
    expect(db.prepare("SELECT message_id, summary FROM triage").all()).toEqual([{ message_id: a, summary: null }]);
    expect(b).toBeGreaterThan(0);
  });
});

describe("JevClient", () => {
  it("retries 429 and maps 401", async () => {
    let n = 0;
    const flaky = (async () => (++n === 1 ? new Response("{}", { status: 429, headers: { "retry-after": "0" } }) : new Response(JSON.stringify({ model: "m", answers: {}, usage: { input_tokens: 1, output_tokens: 0 } })))) as unknown as typeof fetch;
    await new JevClient("k", { fetch: flaky }).decide("s", {});
    expect(n).toBe(2);
    const denied = (async () => new Response('{"detail":"bad key"}', { status: 401 })) as unknown as typeof fetch;
    await expect(new JevClient("k", { fetch: denied }).decide("s", {})).rejects.toThrow("Jev: invalid API key");
  });
});

describe("AI settings API + inbox tabs", () => {
  const TOKEN = "t".repeat(40);
  const noSync: SyncControl = { add() {}, async remove() {}, get: () => undefined, status: () => [], subscribe: () => () => {}, notify() {} };
  const call = (method: string, path: string, body?: unknown) =>
    createApp({ backgroundFetch: null, db, vault, ownerToken: TOKEN, testImap: async () => ({ ok: true, folders: [] }), sync: noSync, ai: { settings, triage: service() } }).request(path, {
      method,
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });

  it("stores keys encrypted and never returns them", async () => {
    const res = await call("PUT", "/api/settings/ai", { enabled: true, jevKey: "secret-jev", claudeKey: "sk-ant-secret" });
    const json = await res.json();
    expect(JSON.stringify(json)).not.toContain("secret");
    expect(json).toMatchObject({ enabled: true, keys: { jev: true, claude: true }, summaryModel: "claude-opus-5-5" });
    expect(JSON.stringify(db.prepare("SELECT value FROM settings").all())).not.toContain("secret");
    const cleared = await (await call("PUT", "/api/settings/ai", { claudeKey: "" })).json();
    expect(cleared.keys).toEqual({ jev: true, claude: false });
    expect((await call("PUT", "/api/settings/ai", { summaryModel: "gpt-9" })).status).toBe(400);
  });

  it("filters the inbox by tab and returns counts", async () => {
    settings.update({ enabled: true, jevKey: "k", claudeKey: "c" });
    seed("Lunch on Friday?");
    seed("Weekly Digest");
    seed("Hotel booking confirmed");
    seed("YOU WIN a prize");
    seed("Account notice");
    const t = service();
    t.kick();
    await waitIdle(t);
    const inbox = async (tab: string) => (await (await call("GET", `/api/inbox?tab=${tab}`)).json()) as { tabs: Record<string, number>; items: Array<{ subject: string }> };
    const all = await inbox("all");
    expect(all.tabs).toEqual({ all: 5, people: 1, reply: 1, updates: 2, newsletters: 1, spam: 1 });
    expect((await inbox("people")).items.map((i) => i.subject)).toEqual(["Lunch on Friday?"]);
    expect((await inbox("spam")).items.map((i) => i.subject)).toEqual(["YOU WIN a prize"]);
    expect((await inbox("updates")).items.map((i) => i.subject).sort()).toEqual(["Account notice", "Hotel booking confirmed"]);
  });
});

describe("trusted senders", () => {
  it("never marks a trusted sender as spam, and still summarises them", async () => {
    settings.update({ enabled: true, jevKey: "j", claudeKey: "c" });
    db.prepare("INSERT INTO trusted_senders (pattern) VALUES ('x@y.z')").run();
    const t = service();
    const id = seed("WIN a car (Hotel deal)");
    const r = await t.triageMessage(id);
    expect(r.isSpam).toBe(false);
    expect((db.prepare("SELECT is_spam, spam_prob FROM triage WHERE message_id = ?").get(id) as { is_spam: number; spam_prob: number })).toMatchObject({ is_spam: 0, spam_prob: 0.97 });
    expect(summarised).toContain("WIN a car (Hotel deal)");
  });
});
