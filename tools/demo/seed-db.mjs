// Demo data: AI results, a Today brief and MCP activity, written straight into a throwaway server's database,
// so screenshots show the AI features without calling any AI service. Run after the mail has synced.
import { createRequire } from "node:module";
const Database = createRequire("/app/server/package.json")("better-sqlite3");
const db = new Database(process.argv[2] ?? "/demo-data/inbox.db");

// subject prefix → triage result
const TRIAGE = [
  ["Dinner on Saturday?", { category: "people", needs_reply: 1, reply_prob: 0.93, summary: "Jamie asks if you're free for dinner on Saturday at 7pm and offers to book for four." }],
  ["Your flight to Lisbon", { category: "booking", summary: "Flight SK 482 to Lisbon on Friday 18 Dec, departing 08:15; check-in opens 24h before.", mentioned_date: 2 }],
  ["Issue #142", { category: "newsletter" }],
  ["Congratulations Alex!", { category: "marketing", is_spam: 1, spam_prob: 0.97 }],
  ["Appointment reminder", { category: "booking", summary: "Dental check-up with Dr. Okafor on Tuesday 22 Dec at 10:30; reply C to confirm.", mentioned_date: 6 }],
  ["Photos from the hike", { category: "people", summary: "Sam sorted the hike photos and will share the album." }],
  ["Your December statement", { category: "notification" }],
  ["Order #48213", { category: "receipt" }],
  ["Winter sale", { category: "marketing" }],
  ["Q1 roadmap review", { category: "people", needs_reply: 1, reply_prob: 0.96, summary: "Priya wants your comments on the onboarding and billing sections of the Q1 roadmap by Thursday." }],
  ["Re: Website copy", { category: "people", summary: "Tom likes the new homepage copy and will send two small pricing-page tweaks this afternoon." }],
  ["Invoice INV-2049", { category: "receipt", summary: "Ostrander Studio invoice INV-2049 for €3,200, due 31 December." }],
  ["URGENT: Verify your mailbox", { category: "notification", is_spam: 1, spam_prob: 0.94 }],
  ["3 issues were assigned", { category: "notification" }],
  ["Your ticket: Product Summit", { category: "booking", summary: "Ticket for Product Summit on 14 January; doors open at 09:00." }],
  ["Lunch tomorrow?", { category: "people", summary: "Lena suggests lunch tomorrow to talk about the analytics dashboard." }],
];
const dayOffset = (n) => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return d.toISOString().slice(0, 10);
};
const insert = db.prepare(
  `INSERT OR REPLACE INTO triage (message_id, category, is_spam, spam_prob, needs_reply, reply_prob, summary, mentioned_date, models) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'demo')`,
);
const inbox = db.prepare(`SELECT m.id, m.subject FROM messages m JOIN folders f ON f.id = m.folder_id WHERE f.special_use = '\\Inbox'`).all();
let n = 0;
for (const m of inbox) {
  const hit = TRIAGE.find(([p]) => m.subject?.startsWith(p));
  const t = hit ? hit[1] : { category: "notification" };
  insert.run(m.id, t.category, t.is_spam ?? 0, t.spam_prob ?? 0.02, t.needs_reply ?? 0, t.reply_prob ?? 0.05, t.summary ?? null, t.mentioned_date != null ? dayOffset(t.mentioned_date) : null);
  n++;
}

const setting = db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value");
setting.run(
  "today.brief",
  JSON.stringify({
    headline: "A busy Wednesday, then Lisbon on Friday.",
    items: [
      { icon: "reply", text: "Priya needs your roadmap comments by Thursday, and Jamie is waiting on Saturday dinner." },
      { icon: "work", text: "Q1 roadmap review at 2pm, after lunch with Lena." },
      { icon: "travel", text: "Flight SK 482 to Lisbon leaves Friday at 08:15; check in from Thursday morning." },
      { icon: "bill", text: "Ostrander Studio invoice INV-2049 (€3,200) is due 31 December." },
      { icon: "dentist", text: "Dental check-up next Tuesday at 10:30." },
    ],
    fingerprint: "demo",
    generatedAt: new Date(new Date().setHours(8, 2, 0, 0)).toISOString(),
    model: "claude-opus-5-5",
  }),
);

// MCP activity: a connected app and a few logged tool calls.
db.prepare("INSERT OR REPLACE INTO oauth_clients (client_id, name, redirect_uris, created_at, last_used_at) VALUES ('demo-client', 'Claude', '[\"https://claude.ai/api/mcp/auth_callback\"]', datetime('now','-9 days'), datetime('now','-12 minutes'))").run();
const log = db.prepare("INSERT INTO mcp_log (at, client, tool, args, ok) VALUES (datetime('now', ?), ?, ?, ?, ?)");
for (const [ago, client, tool, args, ok] of [
  ["-3 hours", "Claude", "inbox_overview", "{}", 1],
  ["-3 hours", "Claude", "list_events", '{"start":"today","days":7}', 1],
  ["-2 hours", "Claude", "search_mail", '{"query":"invoice"}', 1],
  ["-2 hours", "Claude", "get_message", '{"id":12}', 1],
  ["-40 minutes", "Claude Code", "list_unread", '{"limit":20}', 1],
  ["-25 minutes", "Claude", "create_draft", '{"account":"alex@larchworks.io","to":["priya.shah@larchworks.io"],"subject":"Re: Q1 roadmap review"}', 1],
  ["-12 minutes", "Claude", "archive", '{"id":4}', 0],
]) log.run(ago, client, tool, args, ok);

db.close();
console.log(`demo db seeded: ${n} triage rows, brief, MCP log`);
