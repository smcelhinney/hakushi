import type { DB } from "../db.js";
import { isTrusted } from "../mail/trusted.js";
import { AiSettings } from "./settings.js";
import { JevClient, type ChoiceAnswer, type NoulAnswer, type Question } from "./jev.js";
import { ClaudeSummariser, describeClaudeError, type Summary } from "./claude.js";

export const CATEGORIES = {
  people: "A personal message written by a real person to the recipient: a friend, family member, colleague or client.",
  newsletter: "A newsletter, digest or editorial content the recipient subscribed to.",
  marketing: "Promotions, offers, product announcements, surveys, review requests, and cold sales or outreach emails from strangers pitching services or asking for a call.",
  notification: "Automated alerts and account notices: security alerts, sign-in codes, app notifications, policy or terms updates.",
  receipt: "Receipts, invoices, payment confirmations, order and shipping updates.",
  booking: "Bookings, reservations, appointments, travel, tickets and calendar invitations.",
} as const;
export type Category = keyof typeof CATEGORIES;

export const QUESTIONS: Record<string, Question> = {
  spam: {
    type: "noul",
    instructions: "Is this email spam, phishing or a scam?",
    criteria: {
      true: "Unsolicited bulk mail the recipient never asked for, fraud, impersonation, or messages pushing malicious links or attachments.",
      false: "Legitimate mail, including newsletters and notifications from services the recipient uses.",
    },
  },
  category: { type: "choice", instructions: "What kind of email is this?", criteria: CATEGORIES },
  needs_reply: {
    type: "noul",
    instructions: "Does this email expect a personal reply from the recipient?",
    criteria: {
      true: "Someone the recipient knows or does business with asks a question, requests something, or is waiting on an answer.",
      false: "Automated mail, announcements, receipts, or unsolicited sales and outreach emails, even if they ask for a reply or a call.",
    },
  },
};

const REPLY_THRESHOLD = 0.6;
const SUMMARISE: Category[] = ["people", "booking"];
const MAX_ATTEMPTS = 3;

type Candidate = {
  id: number;
  account_id: number;
  from_name: string | null;
  from_addr: string | null;
  to_addrs: string | null;
  subject: string | null;
  date: string | null;
  preview: string | null;
  list_unsubscribe: string | null;
};

export type TriageResult = {
  category: Category;
  isSpam: boolean;
  spamProb: number;
  needsReply: boolean;
  replyProb: number;
  summary: string | null;
  mentionedDate: string | null;
};

/** Jev's "state": the email as structured data, kept small. */
export function emailState(m: Candidate) {
  return {
    from: m.from_name ? `${m.from_name} <${m.from_addr ?? ""}>` : (m.from_addr ?? ""),
    to: m.to_addrs ?? "",
    subject: m.subject ?? "",
    has_unsubscribe_link: !!m.list_unsubscribe,
    sender_looks_automated: /no-?reply|notifications?@|mailer|bounce|alerts?@/i.test(m.from_addr ?? ""),
    body: (m.preview ?? "").slice(0, 2000),
  };
}

/**
 * Background triage: Jev decides spam / category / needs-reply for each new INBOX message;
 * Claude summarises the ones worth reading (people, bookings, anything needing a reply).
 */
export class TriageService {
  private running = false;
  private again = false;
  private timer?: NodeJS.Timeout;
  private failures = new Map<number, number>();
  lastError: string | null = null;

  constructor(
    private db: DB,
    private settings: AiSettings,
    private onChanged: (accountId: number) => void,
    private log: (m: string) => void = () => {},
    private clients: { jev?: (key: string) => JevClient; claude?: (key: string, model: Parameters<typeof makeSummariser>[1]) => ClaudeSummariser } = {},
  ) {}

  start(intervalMs = 60_000) {
    this.timer = setInterval(() => this.kick(), intervalMs);
    this.kick();
  }
  stop() {
    clearInterval(this.timer);
  }

  /** Run soon (coalesces). */
  kick() {
    if (this.running) {
      this.again = true;
      return;
    }
    void this.run();
  }

  stats() {
    const { excludedAccounts } = this.settings.config();
    const q = (sql: string) => (this.db.prepare(sql).get() as { n: number }).n;
    return {
      triaged: q(`SELECT count(*) n FROM triage`),
      pending: this.candidates(1_000_000, excludedAccounts).length,
      lastError: this.lastError,
    };
  }

  private candidates(limit: number, excluded: number[]): Candidate[] {
    const skip = excluded.length ? `AND m.account_id NOT IN (${excluded.map(Number).join(",")})` : "";
    return this.db
      .prepare(
        `SELECT m.id, m.account_id, m.from_name, m.from_addr, m.to_addrs, m.subject, m.date, m.preview, m.list_unsubscribe
         FROM messages m JOIN folders f ON f.id = m.folder_id LEFT JOIN triage t ON t.message_id = m.id
         WHERE f.special_use = '\\Inbox' AND COALESCE(m.blocked, 0) = 0 AND t.message_id IS NULL AND m.preview_fetched = 1 ${skip}
         ORDER BY m.date DESC LIMIT ?`,
      )
      .all(limit) as Candidate[];
  }

  private async run() {
    this.running = true;
    try {
      do {
        this.again = false;
        const cfg = this.settings.config();
        const keys = this.settings.keys();
        if (!cfg.enabled || !keys.jev) return;
        const todo = this.candidates(200, cfg.excludedAccounts).filter((c) => (this.failures.get(c.id) ?? 0) < MAX_ATTEMPTS);
        for (let i = 0; i < todo.length; i += 4) {
          await Promise.all(todo.slice(i, i + 4).map((c) => this.triageOne(c).catch(() => {})));
        }
      } while (this.again);
    } finally {
      this.running = false;
    }
  }

  private async triageOne(c: Candidate) {
    try {
      const r = await this.classify(c);
      this.save(c.id, r);
      this.lastError = null;
      this.onChanged(c.account_id);
    } catch (err) {
      this.failures.set(c.id, (this.failures.get(c.id) ?? 0) + 1);
      this.lastError = (err as Error).message;
      this.log(`triage failed for message ${c.id}: ${this.lastError}`);
      throw err;
    }
  }

  /** Classify one message right now (also used by the "re-run AI" button, for any folder). */
  async triageMessage(messageId: number): Promise<TriageResult> {
    const c = this.db
      .prepare(`SELECT id, account_id, from_name, from_addr, to_addrs, subject, date, preview, list_unsubscribe FROM messages WHERE id = ?`)
      .get(messageId) as Candidate | undefined;
    if (!c) throw new Error("message not found");
    if (this.settings.config().excludedAccounts.includes(c.account_id)) throw new Error("AI is turned off for this account");
    const r = await this.classify(c);
    this.save(c.id, r);
    this.onChanged(c.account_id);
    return r;
  }

  private async classify(c: Candidate): Promise<TriageResult> {
    const cfg = this.settings.config();
    const keys = this.settings.keys();
    if (!keys.jev) throw new Error("No Jev API key set");
    const jev = (this.clients.jev ?? ((k) => new JevClient(k)))(keys.jev);
    const res = await jev.decide(emailState(c), QUESTIONS);
    const spamProb = (res.answers.spam as NoulAnswer).noul;
    const category = (res.answers.category as ChoiceAnswer).choice as Category;
    const replyProb = (res.answers.needs_reply as NoulAnswer).noul;
    // Trusted senders ("Not spam") are never marked spam, whatever the model says.
    const isSpam = !isTrusted(this.db, c.from_addr) && spamProb >= cfg.spamThreshold;
    // Only mail from real people can "need a reply"; cold pitches ask for calls too.
    const needsReply = !isSpam && category === "people" && replyProb >= REPLY_THRESHOLD;

    let summary: Summary | null = null;
    if (keys.claude && !isSpam && (needsReply || SUMMARISE.includes(category))) {
      try {
        const claude = (this.clients.claude ?? makeSummariser)(keys.claude, cfg.summaryModel);
        summary = await claude.summarise({
          from: c.from_name ? `${c.from_name} <${c.from_addr}>` : (c.from_addr ?? ""),
          to: c.to_addrs,
          subject: c.subject,
          date: c.date,
          body: c.preview ?? "",
        });
      } catch (err) {
        // The classification is still useful without a summary.
        this.lastError = describeClaudeError(err);
        this.log(`summary failed for message ${c.id}: ${this.lastError}`);
      }
    }
    return {
      category,
      isSpam,
      spamProb,
      needsReply,
      replyProb,
      summary: summary?.summary ?? null,
      mentionedDate: summary?.mentioned_date ?? null,
    };
  }

  private save(messageId: number, r: TriageResult) {
    const cfg = this.settings.config();
    this.db
      .prepare(
        `INSERT INTO triage (message_id, category, is_spam, spam_prob, needs_reply, reply_prob, summary, mentioned_date, models)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (message_id) DO UPDATE SET category = excluded.category, is_spam = excluded.is_spam, spam_prob = excluded.spam_prob,
           needs_reply = excluded.needs_reply, reply_prob = excluded.reply_prob, summary = excluded.summary,
           mentioned_date = excluded.mentioned_date, models = excluded.models, created_at = datetime('now')`,
      )
      .run(
        messageId,
        r.category,
        r.isSpam ? 1 : 0,
        r.spamProb,
        r.needsReply ? 1 : 0,
        r.replyProb,
        r.summary,
        r.mentionedDate,
        JSON.stringify({ jev: "jev-1.14.0", summary: r.summary ? cfg.summaryModel : null }),
      );
  }
}

export const makeSummariser = (key: string, model: import("./settings.js").SummaryModel) => new ClaudeSummariser(key, model);
