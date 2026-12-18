import type { DB } from "../db.js";
import type { SyncControl } from "./sync-manager.js";

export type BlockKind = "address" | "domain";
export type BlockAction = "junk" | "trash" | "archive";
export type BlockEntry = { id: number; pattern: string; kind: BlockKind; action: BlockAction; hits: number; lastHitAt: string | null; createdAt: string };

/** Big shared mail providers: blocking a whole domain like these blocks huge numbers of unrelated people. */
export const SHARED_PROVIDERS = new Set([
  "gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "hotmail.co.uk", "live.com", "msn.com", "yahoo.com", "yahoo.co.uk",
  "icloud.com", "me.com", "mac.com", "aol.com", "proton.me", "protonmail.com", "pm.me", "gmx.com", "gmx.net", "gmx.de", "web.de",
  "zoho.com", "yandex.com", "yandex.ru", "mail.com", "fastmail.com", "hey.com", "tutanota.com", "eircom.net",
]);

/** Lower-case, trimmed, with any +tag removed from the local part ("Name+news@X.com" → "name@x.com"). */
export function normaliseAddress(address: string): string {
  const a = address.trim().toLowerCase().replace(/^.*<([^>]+)>.*$/, "$1");
  const at = a.lastIndexOf("@");
  if (at < 1) return a;
  return `${a.slice(0, at).replace(/\+.*$/, "")}@${a.slice(at + 1)}`;
}
const domainOf = (address: string) => normaliseAddress(address).split("@")[1] ?? "";
const isAddress = (v: string) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v);
const isDomain = (v: string) => /^(?!-)[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(v);

/** Does this entry match a From address? Domains also match their subdomains. */
export function entryMatches(e: Pick<BlockEntry, "pattern" | "kind">, from: string | null | undefined): boolean {
  if (!from) return false;
  if (e.kind === "address") return normaliseAddress(from) === e.pattern;
  const d = domainOf(from);
  return d === e.pattern || d.endsWith(`.${e.pattern}`);
}

/** What to SEARCH FROM on the server: the domain (a substring match, so subdomains and +tags are found too).
 *  Every hit is then checked exactly with entryMatches before anything moves. */
const searchTokenFor = (e: Pick<BlockEntry, "pattern" | "kind">) => (e.kind === "address" ? e.pattern.split("@")[1]! : e.pattern);

type Row = { id: number; pattern: string; kind: BlockKind; action: BlockAction; hits: number; last_hit_at: string | null; created_at: string };
const toEntry = (r: Row): BlockEntry => ({ id: r.id, pattern: r.pattern, kind: r.kind, action: r.action, hits: r.hits, lastHitAt: r.last_hit_at, createdAt: r.created_at });

/**
 * Block senders across every account. Hakushi enforces it (IMAP has no portable server-side filters):
 * matching inbox mail is hidden at once (messages.blocked) and kept away from AI triage, then moved on the server to
 * the account's Junk, Trash or Archive folder.
 */
export class BlockList {
  private entries: BlockEntry[] = [];
  private watermark = new Map<number, number>(); // per account: highest message id already checked
  private timers = new Map<number, NodeJS.Timeout>();
  private running = new Set<number>();

  constructor(
    private db: DB,
    private sync: SyncControl,
    private log: (m: string) => void = () => {},
  ) {
    this.reload();
    // New mail on any account: hide matches at once (subscribers run in order, so this lands before AI triage's timer).
    sync.subscribe((accountId) => this.onChanged(accountId));
  }

  private reload() {
    this.entries = (this.db.prepare("SELECT * FROM blocked_senders ORDER BY created_at DESC, id DESC").all() as Row[]).map(toEntry);
  }

  list(): BlockEntry[] {
    this.reload();
    return this.entries;
  }

  match(from: string | null | undefined): BlockEntry | undefined {
    return this.entries.find((e) => entryMatches(e, from));
  }

  /** Your own addresses (and own non-shared domains) can't be blocked. */
  private own() {
    const emails = (this.db.prepare("SELECT email FROM accounts").all() as { email: string }[]).map((r) => normaliseAddress(r.email));
    return { addresses: new Set(emails), domains: new Set(emails.map((e) => e.split("@")[1] ?? "").filter((d) => d && !SHARED_PROVIDERS.has(d))) };
  }

  /** Validate and normalise what to block. */
  check(sender: string, kind: BlockKind): { pattern: string; sharedProvider: boolean } | { error: string } {
    const raw = sender.trim().toLowerCase();
    const pattern = kind === "address" ? normaliseAddress(raw) : raw.replace(/^.*@/, "").replace(/^\.+/, "");
    if (kind === "address" && !isAddress(pattern)) return { error: "That doesn't look like an email address." };
    if (kind === "domain" && !isDomain(pattern)) return { error: "That doesn't look like a domain." };
    const own = this.own();
    if (kind === "address" && own.addresses.has(pattern)) return { error: "That's one of your own addresses." };
    if (kind === "domain" && own.domains.has(pattern)) return { error: "That's your own domain." };
    return { pattern, sharedProvider: kind === "domain" && SHARED_PROVIDERS.has(pattern) };
  }

  /** Add (or update) an entry. `enforceNow: false` when the caller moves existing mail itself first (avoids two movers). */
  add(sender: string, kind: BlockKind, action: BlockAction, opts: { enforceNow?: boolean } = {}): BlockEntry | { error: string } {
    const c = this.check(sender, kind);
    if ("error" in c) return c;
    this.db
      .prepare("INSERT INTO blocked_senders (pattern, kind, action) VALUES (?, ?, ?) ON CONFLICT (pattern) DO UPDATE SET kind = excluded.kind, action = excluded.action")
      .run(c.pattern, kind, action);
    this.reload();
    this.markAll();
    if (opts.enforceNow !== false) this.enforceAll();
    return this.entries.find((e) => e.pattern === c.pattern)!;
  }

  /** Move whatever is still hidden in every account's inbox, shortly. */
  enforceAll() {
    for (const id of this.accountIds()) this.schedule(id, 50);
  }

  remove(id: number): boolean {
    const n = this.db.prepare("DELETE FROM blocked_senders WHERE id = ?").run(id).changes;
    this.reload();
    this.markAll(); // anything still waiting in an inbox and no longer matched shows again
    for (const a of this.accountIds()) this.sync.notify(a);
    return n > 0;
  }

  private accountIds() {
    return (this.db.prepare("SELECT id FROM accounts").all() as { id: number }[]).map((r) => r.id);
  }

  /** Cached mail the blocklist watches: each account's inbox and its spam folder. */
  private watchedRows(accountId: number | null, afterId = 0) {
    return this.db
      .prepare(
        `SELECT m.id, m.account_id, m.from_addr, m.blocked, f.special_use FROM messages m JOIN folders f ON f.id = m.folder_id
         WHERE f.special_use IN ('\\Inbox', '\\Junk') AND m.id > ? ${accountId === null ? "" : "AND m.account_id = ?"}`,
      )
      .all(...(accountId === null ? [afterId] : [afterId, accountId])) as Array<{ id: number; account_id: number; from_addr: string | null; blocked: number; special_use: string }>;
  }

  /** Should this cached message be hidden and moved? Inbox mail always; spam only when the entry sends it elsewhere. */
  private hides(row: { from_addr: string | null; special_use: string }): boolean {
    const e = this.match(row.from_addr);
    return !!e && (row.special_use === "\\Inbox" || e.action !== "junk");
  }

  /** Re-evaluate every cached inbox message (after the list changes, and at start-up). */
  markAll() {
    const set = this.db.prepare("UPDATE messages SET blocked = ? WHERE id = ?");
    const tx = this.db.transaction(() => {
      for (const r of this.watchedRows(null)) {
        const b = this.hides(r) ? 1 : 0;
        if (b !== r.blocked) set.run(b, r.id);
        this.watermark.set(r.account_id, Math.max(this.watermark.get(r.account_id) ?? 0, r.id));
      }
    });
    tx();
  }

  /** Called on every sync change: hide new matching mail now (before triage), and move it shortly. */
  onChanged(accountId: number) {
    if (!this.entries.length) return;
    const rows = this.watchedRows(accountId, this.watermark.get(accountId) ?? 0);
    let hits = 0;
    for (const r of rows) {
      this.watermark.set(accountId, Math.max(this.watermark.get(accountId) ?? 0, r.id));
      if (!r.blocked && this.hides(r)) {
        this.db.prepare("UPDATE messages SET blocked = 1 WHERE id = ?").run(r.id);
        hits++;
      }
    }
    const waiting = (this.db.prepare(`SELECT count(*) n FROM messages m JOIN folders f ON f.id = m.folder_id WHERE f.special_use IN ('\\Inbox', '\\Junk') AND m.account_id = ? AND m.blocked = 1`).get(accountId) as { n: number }).n;
    if (hits || waiting) this.schedule(accountId, 300);
  }

  private schedule(accountId: number, ms: number) {
    clearTimeout(this.timers.get(accountId));
    const t = setTimeout(() => void this.enforce(accountId), ms);
    t.unref?.();
    this.timers.set(accountId, t);
  }

  stop() {
    for (const t of this.timers.values()) clearTimeout(t);
  }

  /** Move this account's hidden (blocked) inbox mail to each entry's target folder. */
  async enforce(accountId: number): Promise<number> {
    if (this.running.has(accountId)) return 0;
    const s = this.sync.get(accountId);
    if (!s) return 0;
    this.running.add(accountId);
    let moved = 0;
    try {
      const rows = this.db
        .prepare(`SELECT m.uid, m.from_addr, f.path FROM messages m JOIN folders f ON f.id = m.folder_id WHERE f.special_use IN ('\\Inbox', '\\Junk') AND m.account_id = ? AND m.blocked = 1`)
        .all(accountId) as Array<{ uid: number; from_addr: string | null; path: string }>;
      // Group by source folder and entry: one MOVE per (folder, destination).
      const groups = new Map<string, { entry: BlockEntry; path: string; uids: number[] }>();
      for (const r of rows) {
        const e = this.match(r.from_addr);
        if (!e) continue;
        const key = `${r.path}\u0000${e.id}`;
        groups.set(key, { entry: e, path: r.path, uids: [...(groups.get(key)?.uids ?? []), r.uid] });
      }
      for (const { entry, path, uids } of groups.values()) {
        const target = s.blockTarget(entry.action);
        if (path === target) continue;
        await s.moveUids(path, uids, target);
        this.hit(entry.id, uids.length);
        moved += uids.length;
        this.log(`[account ${accountId}] blocked ${uids.length} message(s) from ${entry.pattern}: ${path} → ${target}`);
      }
    } catch (err) {
      this.log(`[account ${accountId}] moving blocked mail failed (kept hidden, will retry): ${(err as Error).message}`);
      this.schedule(accountId, 60_000);
    } finally {
      this.running.delete(accountId);
    }
    return moved;
  }

  private hit(id: number, n: number) {
    this.db.prepare("UPDATE blocked_senders SET hits = hits + ?, last_hit_at = datetime('now') WHERE id = ?").run(n, id);
  }

  /** How much inbox mail on the servers (not only the cache) already matches. */
  async preview(entry: Pick<BlockEntry, "pattern" | "kind">): Promise<Array<{ accountId: number; inbox: number; junk: number }>> {
    const out: Array<{ accountId: number; inbox: number; junk: number }> = [];
    const match = (from: string) => entryMatches(entry, from);
    for (const accountId of this.accountIds()) {
      const s = this.sync.get(accountId);
      if (!s) continue;
      const inbox = await s.folderUidsFrom("INBOX", searchTokenFor(entry), match).catch(() => []);
      const junkPath = s.junkPath();
      const junk = junkPath ? await s.folderUidsFrom(junkPath, searchTokenFor(entry), match).catch(() => []) : [];
      out.push({ accountId, inbox: inbox.length, junk: junk.length });
    }
    return out;
  }

  /**
   * Move mail already on the servers that matches this entry (older than the cache too): from each inbox, and from
   * the spam folder unless the entry's destination is the spam folder itself.
   */
  async applyExisting(entry: BlockEntry): Promise<number> {
    let total = 0;
    const match = (from: string) => entryMatches(entry, from);
    for (const accountId of this.accountIds()) {
      const s = this.sync.get(accountId);
      if (!s) continue;
      const target = s.blockTarget(entry.action);
      const junkPath = s.junkPath();
      const sources = ["INBOX", ...(entry.action !== "junk" && junkPath ? [junkPath] : [])].filter((p) => p !== target);
      for (const path of sources) {
        try {
          const uids = await s.folderUidsFrom(path, searchTokenFor(entry), match);
          if (!uids.length) continue;
          await s.moveUids(path, uids, target);
          this.hit(entry.id, uids.length);
          total += uids.length;
          this.log(`[account ${accountId}] moved ${uids.length} existing message(s) from ${entry.pattern}: ${path} → ${target}`);
        } catch (err) {
          this.log(`[account ${accountId}] moving existing mail from ${entry.pattern} (${path}) failed: ${(err as Error).message}`);
        }
      }
    }
    return total;
  }
}
