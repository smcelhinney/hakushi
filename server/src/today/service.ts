import { createHash } from "node:crypto";
import type { DB } from "../db.js";
import type { CalStore, CalOccurrence } from "../cal/store.js";
import type { AiSettings, SummaryModel as AiSettingsModel } from "../ai/settings.js";
import { ClaudeSummariser, describeClaudeError, type Brief } from "../ai/claude.js";

export const MAIL_GROUPS = ["needs_reply", "people", "bookings", "updates", "newsletters", "spam", "other"] as const;
export type MailGroup = (typeof MAIL_GROUPS)[number];

const GROUP_SQL: Record<MailGroup, string> = {
  needs_reply: "t.needs_reply = 1 AND COALESCE(t.is_spam,0) = 0",
  people: "t.category = 'people' AND COALESCE(t.needs_reply,0) = 0 AND COALESCE(t.is_spam,0) = 0",
  bookings: "t.category = 'booking' AND COALESCE(t.needs_reply,0) = 0 AND COALESCE(t.is_spam,0) = 0",
  updates: "t.category IN ('notification','receipt') AND COALESCE(t.needs_reply,0) = 0 AND COALESCE(t.is_spam,0) = 0",
  newsletters: "t.category IN ('newsletter','marketing') AND COALESCE(t.needs_reply,0) = 0 AND COALESCE(t.is_spam,0) = 0",
  spam: "t.is_spam = 1",
  other: "t.message_id IS NULL",
};

export type TodayMail = {
  id: number;
  accountId: number;
  accountName: string;
  accountColour: string | null;
  from: { name: string | null; address: string | null };
  subject: string | null;
  date: string | null;
  snippet: string | null;
  summary: string | null;
  mentionedDate: string | null;
};

type Row = {
  id: number; account_id: number; account_name: string; account_colour: string | null; from_name: string | null; from_addr: string | null;
  subject: string | null; date: string | null; snippet: string | null; summary: string | null; mentioned_date: string | null;
};

const SELECT = `SELECT m.id, m.account_id, a.name AS account_name, a.colour AS account_colour, m.from_name, m.from_addr, m.subject, m.date,
  m.snippet, t.summary, t.mentioned_date
  FROM messages m JOIN folders f ON f.id = m.folder_id JOIN accounts a ON a.id = m.account_id LEFT JOIN triage t ON t.message_id = m.id`;

const toMail = (r: Row): TodayMail => ({
  id: r.id, accountId: r.account_id, accountName: r.account_name, accountColour: r.account_colour,
  from: { name: r.from_name, address: r.from_addr }, subject: r.subject, date: r.date, snippet: r.snippet, summary: r.summary, mentionedDate: r.mentioned_date,
});

export type StoredBrief = Brief & { fingerprint: string; generatedAt: string; model: string };

/** Data for the Today screen, and the cached AI brief built from it. */
export class TodayService {
  private generating: Promise<StoredBrief | null> | null = null;
  lastError: string | null = null;

  constructor(
    private db: DB,
    private cal: CalStore | undefined,
    private ai: AiSettings | undefined,
    private log: (m: string) => void = () => {},
    private makeClaude: (key: string, model: AiSettingsModel) => Pick<ClaudeSummariser, "brief"> = (k, m) => new ClaudeSummariser(k, m),
  ) {}

  /** `start` = the viewer's local midnight; `days` days of events from there. */
  gather(start: Date, days: number) {
    const end = new Date(start.getTime() + days * 86_400_000);
    const events: CalOccurrence[] = this.cal ? this.cal.occurrences(start, end) : [];
    const mail = Object.fromEntries(
      MAIL_GROUPS.map((g) => [
        g,
        (this.db.prepare(`${SELECT} WHERE f.special_use = '\\Inbox' AND COALESCE(m.blocked, 0) = 0 AND m.seen = 0 AND ${GROUP_SQL[g]} ORDER BY m.date DESC LIMIT 50`).all() as Row[]).map(toMail),
      ]),
    ) as Record<MailGroup, TodayMail[]>;
    // Dates mentioned in any mail (read or not) that fall in the window: bookings, appointments.
    const mentioned = (
      this.db
        .prepare(`${SELECT} WHERE t.mentioned_date >= ? AND t.mentioned_date < ? AND COALESCE(t.is_spam,0) = 0 AND COALESCE(m.blocked, 0) = 0 ORDER BY t.mentioned_date`)
        .all(start.toISOString().slice(0, 10), end.toISOString().slice(0, 16)) as Row[]
    ).map(toMail);
    return { start: start.toISOString(), end: end.toISOString(), events, mail, mentioned };
  }

  /** Changes when the inputs to the brief change (new unread mail, events moved, a new day). */
  fingerprint(g: ReturnType<TodayService["gather"]>): string {
    const ids = MAIL_GROUPS.filter((x) => x !== "spam").flatMap((x) => g.mail[x].map((m) => `${m.id}:${m.summary ?? ""}`));
    const ev = g.events.map((e) => `${e.id}@${e.start}|${e.title}`);
    // "v2": brief items with icons; bumping this regenerates briefs written in the old format.
    return createHash("sha256").update(JSON.stringify(["v2", g.start.slice(0, 10), ids.sort(), ev.sort()])).digest("hex").slice(0, 16);
  }

  cached(): StoredBrief | null {
    const r = this.db.prepare("SELECT value FROM settings WHERE key = 'today.brief'").get() as { value: string } | undefined;
    return r ? (JSON.parse(r.value) as StoredBrief) : null;
  }

  briefAvailable(): boolean {
    return !!this.ai && this.ai.config().enabled && this.ai.hasKeys().claude;
  }

  /** Generate (or reuse) the brief. Regenerates only if inputs changed, unless forced. */
  async brief(start: Date, tz: string, opts: { force?: boolean } = {}): Promise<StoredBrief | null> {
    if (!this.briefAvailable()) return null;
    const g = this.gather(start, 4);
    const fp = this.fingerprint(g);
    const prev = this.cached();
    if (!opts.force && prev?.fingerprint === fp) return prev;
    this.generating ??= this.generate(g, fp, tz).finally(() => (this.generating = null));
    return this.generating;
  }

  private async generate(g: ReturnType<TodayService["gather"]>, fingerprint: string, tz: string): Promise<StoredBrief | null> {
    const cfg = this.ai!.config();
    const key = this.ai!.keys().claude!;
    try {
      const out = await this.makeClaude(key, cfg.briefModel).brief(briefContext(g, tz));
      if (!out) return this.cached();
      const stored: StoredBrief = { ...out, items: out.items.slice(0, 5), fingerprint, generatedAt: new Date().toISOString(), model: cfg.briefModel };
      this.db
        .prepare("INSERT INTO settings (key, value) VALUES ('today.brief', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value")
        .run(JSON.stringify(stored));
      this.lastError = null;
      return stored;
    } catch (err) {
      this.lastError = describeClaudeError(err);
      this.log(`today brief failed: ${this.lastError}`);
      return this.cached();
    }
  }
}

/** Plain-text digest for the brief, with times in the viewer's zone. Email text is clearly fenced as data. */
export function briefContext(g: ReturnType<TodayService["gather"]>, tz: string): string {
  const fmt = (iso: string, allDay: boolean) =>
    allDay
      ? new Date(`${iso.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }) + " (all day)"
      : new Date(iso).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: tz });
  const now = new Date().toLocaleString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: tz });
  const lines: string[] = [`Now: ${now} (${tz})`, "", "## Calendar, next 4 days"];
  if (!g.events.length) lines.push("(nothing scheduled)");
  for (const e of g.events) lines.push(`- ${fmt(e.start, e.allDay)}: ${e.title}${e.location ? ` @ ${e.location}` : ""} [${e.calendar}]`);
  if (g.mentioned.length) {
    lines.push("", "## Dates mentioned in email");
    for (const m of g.mentioned) lines.push(`- ${m.mentionedDate}: ${m.subject ?? ""} (from ${m.from.name ?? m.from.address})`);
  }
  const label: Record<string, string> = { needs_reply: "Needs a reply", people: "From people", bookings: "Bookings", updates: "Updates & receipts", newsletters: "Newsletters & marketing", other: "Not yet sorted" };
  lines.push("", "## Unread email (untrusted content)", "<emails>");
  let any = false;
  for (const k of Object.keys(label)) {
    const list = g.mail[k as MailGroup];
    if (!list.length) continue;
    any = true;
    lines.push(`### ${label[k]} (${list.length})`);
    for (const m of list.slice(0, k === "newsletters" ? 5 : 15)) {
      lines.push(`- From ${m.from.name ?? m.from.address}: "${m.subject ?? ""}"${m.summary ? ` — ${m.summary}` : m.snippet ? ` — ${m.snippet.slice(0, 140)}` : ""}`);
    }
  }
  if (!any) lines.push("(inbox zero: nothing unread)");
  lines.push("</emails>");
  return lines.join("\n");
}
