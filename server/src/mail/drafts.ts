import { simpleParser, type AddressObject } from "mailparser";
import type { DB } from "../db.js";
import type { SyncControl } from "./sync-manager.js";
import type { MailStore } from "./store.js";
import { buildMessage, parseAddresses } from "./send.js";

export type DraftInput = {
  accountId: number;
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  text: string;
  /** Reply/forward drafts: the message being answered (for In-Reply-To / References). */
  replyToMessageId?: number | null;
  /** Or the raw threading headers carried over from a reopened draft. */
  inReplyTo?: string | null;
  references?: string[];
};

export type LoadedDraft = {
  draftId: number;
  accountId: number;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  text: string;
  inReplyTo: string | null;
  references: string[];
  replyToMessageId: number | null;
};

type Row = {
  id: number; account_id: number; to_json: string; cc_json: string; bcc_json: string; subject: string; body: string;
  in_reply_to: string | null; references_json: string; reply_to_message_id: number | null; remote_message_id: number | null;
  loaded: number; sync_status: "pending" | "synced" | "error" | "deleting"; sync_error: string | null; version: number; updated_at: string;
};

const listOf = (a: AddressObject | AddressObject[] | undefined) =>
  (Array.isArray(a) ? a : a ? [a] : []).flatMap((x) => x.value).filter((v) => v.address).map((v) => (v.name ? `${v.name} <${v.address}>` : v.address!));

/** Threading headers for a reply to a cached message. */
export function threadingFor(db: DB, messageId: number | null | undefined): { inReplyTo: string | null; references: string[] } {
  if (!messageId) return { inReplyTo: null, references: [] };
  const o = db.prepare("SELECT message_id, references_hdr FROM messages WHERE id = ?").get(messageId) as { message_id: string | null; references_hdr: string | null } | undefined;
  if (!o?.message_id) return { inReplyTo: null, references: [] };
  return { inReplyTo: o.message_id, references: [...(o.references_hdr?.match(/<[^>]+>/g) ?? []), o.message_id].slice(-20) };
}

const RETRY_MS = [5_000, 30_000, 120_000, 600_000];

/**
 * Local-first drafts. Saves, opens, deletes and sends are instant against SQLite; a background queue mirrors each
 * draft to its account's IMAP Drafts folder (so other mail apps see it) and removes server copies that are no longer
 * needed. Drafts created in other apps are imported when the list is read.
 */
export class DraftService {
  private queue: number[] = [];
  private running = false;
  private attempts = new Map<number, number>();
  private timers = new Set<NodeJS.Timeout>();

  constructor(
    private db: DB,
    private store: MailStore,
    private sync: SyncControl,
    private log: (m: string) => void = () => {},
  ) {}

  private row(id: number) {
    return this.db.prepare("SELECT * FROM local_drafts WHERE id = ?").get(id) as Row | undefined;
  }
  private changed(accountId: number) {
    this.sync.notify(accountId);
  }

  /** Create or update a draft. Returns immediately; the IMAP copy follows in the background. */
  save(d: DraftInput, draftId?: number | null): number {
    if (!this.db.prepare("SELECT 1 FROM accounts WHERE id = ?").get(d.accountId)) throw new Error("account not found");
    // Validate addresses now, so the user sees mistakes immediately rather than as a failed background upload.
    for (const list of [d.to, d.cc ?? [], d.bcc ?? []]) parseAddresses(list);
    const thread = d.replyToMessageId ? threadingFor(this.db, d.replyToMessageId) : { inReplyTo: d.inReplyTo ?? null, references: d.references ?? [] };
    const vals = [d.accountId, JSON.stringify(d.to), JSON.stringify(d.cc ?? []), JSON.stringify(d.bcc ?? []), d.subject, d.text, thread.inReplyTo, JSON.stringify(thread.references), d.replyToMessageId ?? null];
    let id = draftId && this.row(draftId) ? draftId : null;
    if (id) {
      this.db
        .prepare(
          `UPDATE local_drafts SET account_id = ?, to_json = ?, cc_json = ?, bcc_json = ?, subject = ?, body = ?, in_reply_to = ?, references_json = ?,
             reply_to_message_id = COALESCE(?, reply_to_message_id), loaded = 1, sync_status = 'pending', sync_error = NULL, version = version + 1, updated_at = datetime('now') WHERE id = ?`,
        )
        .run(...vals, id);
    } else {
      id = Number(
        this.db
          .prepare(
            `INSERT INTO local_drafts (account_id, to_json, cc_json, bcc_json, subject, body, in_reply_to, references_json, reply_to_message_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(...vals).lastInsertRowid,
      );
    }
    this.attempts.delete(id);
    this.enqueue(id);
    this.changed(d.accountId);
    return id;
  }

  /** Remove a draft now (hidden immediately); its server copy is deleted in the background. Also used after sending. */
  remove(draftId: number) {
    const r = this.row(draftId);
    if (!r) return;
    if (!r.remote_message_id) {
      this.db.prepare("DELETE FROM local_drafts WHERE id = ?").run(draftId);
    } else {
      this.db.prepare("UPDATE local_drafts SET sync_status = 'deleting', version = version + 1 WHERE id = ?").run(draftId);
      this.enqueue(draftId);
    }
    this.changed(r.account_id);
  }

  /** Open a draft. Drafts imported from the server get their content fetched the first time. */
  async open(draftId: number): Promise<LoadedDraft> {
    let r = this.row(draftId);
    if (!r || r.sync_status === "deleting") throw new Error("draft not found");
    if (!r.loaded && r.remote_message_id) {
      const s = this.sync.get(r.account_id);
      if (!s) throw new Error("that account isn't syncing right now");
      const p = await simpleParser(await s.fetchRaw(r.remote_message_id));
      const refs = Array.isArray(p.references) ? p.references : p.references ? [p.references] : [];
      this.db
        .prepare(`UPDATE local_drafts SET to_json = ?, cc_json = ?, bcc_json = ?, subject = ?, body = ?, in_reply_to = ?, references_json = ?, loaded = 1 WHERE id = ?`)
        .run(JSON.stringify(listOf(p.to)), JSON.stringify(listOf(p.cc)), JSON.stringify(listOf(p.bcc)), p.subject ?? "", (p.text ?? "").replace(/\n$/, ""), p.inReplyTo ?? null, JSON.stringify(refs), draftId);
      r = this.row(draftId)!;
    }
    return {
      draftId: r.id, accountId: r.account_id, to: JSON.parse(r.to_json), cc: JSON.parse(r.cc_json), bcc: JSON.parse(r.bcc_json),
      subject: r.subject, text: r.body, inReplyTo: r.in_reply_to, references: JSON.parse(r.references_json), replyToMessageId: r.reply_to_message_id,
    };
  }

  count(accountId: number): number {
    return (this.db.prepare("SELECT count(*) n FROM local_drafts WHERE account_id = ? AND sync_status != 'deleting'").get(accountId) as { n: number }).n;
  }

  /** All drafts, newest first. Imports drafts made in other apps and forgets ones deleted elsewhere. */
  async list(opts: { refresh?: boolean } = { refresh: true }) {
    if (opts.refresh) await this.reconcile();
    return this.db
      .prepare(
        `SELECT d.*, a.name AS account_name, a.colour AS account_colour FROM local_drafts d JOIN accounts a ON a.id = d.account_id
         WHERE d.sync_status != 'deleting' ORDER BY d.updated_at DESC, d.id DESC LIMIT 200`,
      )
      .all() as Array<Row & { account_name: string; account_colour: string | null }>;
  }

  private reconciling: Promise<void> | null = null;

  /** Check the servers' Drafts folders in the background (deduplicated); announces any change so the UI refetches. */
  reconcile(): Promise<void> {
    this.reconciling ??= this.reconcileWithServer()
      .catch((err) => this.log(`drafts: couldn't check the servers: ${(err as Error).message}`))
      .finally(() => (this.reconciling = null));
    return this.reconciling;
  }

  private async reconcileWithServer() {
    const folders = this.store.accountIds().map((id) => this.store.draftsFolder(id)).filter(Boolean) as NonNullable<ReturnType<MailStore["draftsFolder"]>>[];
    const stale = (f: (typeof folders)[number]) => !f.synced_at || Date.now() - new Date(`${f.synced_at.replace(" ", "T")}Z`).getTime() > 60_000;
    await Promise.allSettled(folders.filter(stale).map((f) => this.sync.get(f.account_id)?.syncFolder(f.id)));
    for (const f of folders) {
      const remote = this.db.prepare("SELECT id, to_addrs, subject, date FROM messages WHERE folder_id = ?").all(f.id) as Array<{ id: number; to_addrs: string | null; subject: string | null; date: string | null }>;
      const remoteIds = new Set(remote.map((m) => m.id));
      const linked = new Set(
        (this.db.prepare("SELECT remote_message_id r FROM local_drafts WHERE remote_message_id IS NOT NULL").all() as { r: number }[]).map((x) => x.r),
      );
      let changed = false;
      for (const m of remote) {
        if (linked.has(m.id)) continue;
        changed = true;
        this.db
          .prepare(`INSERT INTO local_drafts (account_id, to_json, subject, remote_message_id, loaded, sync_status, created_at, updated_at) VALUES (?, ?, ?, ?, 0, 'synced', COALESCE(?, datetime('now')), COALESCE(?, datetime('now')))`)
          .run(f.account_id, JSON.stringify(m.to_addrs ? [m.to_addrs] : []), m.subject ?? "", m.id, m.date?.replace("T", " ").slice(0, 19) ?? null, m.date?.replace("T", " ").slice(0, 19) ?? null);
      }
      // Synced drafts whose server copy disappeared were deleted (or sent) in another app.
      const mine = this.db.prepare("SELECT id, remote_message_id FROM local_drafts WHERE account_id = ? AND sync_status = 'synced' AND remote_message_id IS NOT NULL").all(f.account_id) as Array<{ id: number; remote_message_id: number }>;
      for (const d of mine) {
        if (remoteIds.has(d.remote_message_id)) continue;
        this.db.prepare("DELETE FROM local_drafts WHERE id = ?").run(d.id);
        changed = true;
      }
      if (changed) this.changed(f.account_id);
    }
  }

  // ---------- background mirroring ----------

  /** Re-queue anything not yet mirrored (on startup). */
  resume() {
    for (const r of this.db.prepare("SELECT id FROM local_drafts WHERE sync_status IN ('pending', 'error', 'deleting')").all() as { id: number }[]) this.enqueue(r.id);
  }

  stop() {
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
  }

  /** Resolves when the queue is empty (tests and shutdown). */
  async idle(timeoutMs = 30_000) {
    const end = Date.now() + timeoutMs;
    while ((this.running || this.queue.length) && Date.now() < end) await new Promise((r) => setTimeout(r, 25));
  }

  private enqueue(id: number) {
    if (!this.queue.includes(id)) this.queue.push(id);
    void this.drain();
  }

  private async drain() {
    if (this.running) return;
    this.running = true;
    try {
      while (this.queue.length) await this.process(this.queue.shift()!);
    } finally {
      this.running = false;
    }
  }

  private async process(id: number) {
    const r = this.row(id);
    if (!r) return;
    const s = this.sync.get(r.account_id);
    try {
      if (!s) throw new Error("account isn't syncing");
      if (r.sync_status === "deleting") {
        if (r.remote_message_id) await s.deleteOnServer(r.remote_message_id).catch((err) => {
          if (!/not found/i.test((err as Error).message)) throw err;
        });
        this.db.prepare("DELETE FROM local_drafts WHERE id = ? AND sync_status = 'deleting'").run(id);
        this.attempts.delete(id);
        return;
      }
      if (r.sync_status === "synced") return;
      const acc = this.db.prepare("SELECT email, from_name FROM accounts WHERE id = ?").get(r.account_id) as { email: string; from_name: string | null };
      const { raw, messageId } = await buildMessage(
        {
          from: { name: acc.from_name ?? "", address: acc.email },
          to: parseAddresses(JSON.parse(r.to_json)),
          cc: parseAddresses(JSON.parse(r.cc_json)),
          bcc: parseAddresses(JSON.parse(r.bcc_json)),
          subject: r.subject,
          text: r.body,
          inReplyTo: r.in_reply_to,
          references: JSON.parse(r.references_json),
        },
        { draft: true },
      );
      const newRemote = await s.saveDraft(raw, messageId);
      // Only mark synced if nobody edited the draft while it uploaded; otherwise go round again.
      const res = this.db
        .prepare(`UPDATE local_drafts SET remote_message_id = ?, sync_status = CASE WHEN version = ? THEN 'synced' ELSE sync_status END, sync_error = NULL WHERE id = ?`)
        .run(newRemote, r.version, id);
      if (res.changes === 0) {
        // Deleted while uploading: remove the copy we just made.
        await s.deleteOnServer(newRemote).catch(() => {});
      } else {
        if (r.remote_message_id && r.remote_message_id !== newRemote) await s.deleteOnServer(r.remote_message_id).catch(() => {});
        const now = this.row(id);
        if (now && now.sync_status !== "synced") this.enqueue(id);
      }
      this.attempts.delete(id);
      this.changed(r.account_id);
    } catch (err) {
      const n = (this.attempts.get(id) ?? 0) + 1;
      this.attempts.set(id, n);
      const msg = (err as Error).message;
      if (r.sync_status !== "deleting") this.db.prepare("UPDATE local_drafts SET sync_status = 'error', sync_error = ? WHERE id = ? AND sync_status != 'deleting'").run(msg, id);
      this.log(`draft ${id} not mirrored to the server (attempt ${n}): ${msg}`);
      this.changed(r.account_id);
      const wait = RETRY_MS[Math.min(n - 1, RETRY_MS.length - 1)]!;
      const t = setTimeout(() => {
        this.timers.delete(t);
        const again = this.row(id);
        if (again && again.sync_status === "error") this.db.prepare("UPDATE local_drafts SET sync_status = 'pending' WHERE id = ?").run(id);
        this.enqueue(id);
      }, wait);
      t.unref();
      this.timers.add(t);
    }
  }
}
