import { EventEmitter } from "node:events";
import type { ImapFlow, FetchMessageObject, FetchQueryObject, SearchObject } from "imapflow";
import { simpleParser } from "mailparser";
import { makeClient, type ClientExtras } from "../imap/client.js";
import { MailStore, toSequenceSet, type FolderRow, type MessageInsert } from "./store.js";
import { findTextParts, formatAddresses, htmlToText, listAttachments, makeSnippet, parseHeaderBlock, threadKey, toIso, type BodyNode } from "./mime.js";

export type SyncState = "stopped" | "connecting" | "syncing" | "idle" | "error";

export type AccountSyncOptions = {
  windowDays?: number; // how far back to cache INBOX (all unread is always included)
  folderPageSize?: number; // messages fetched when opening a non-INBOX folder
  reconcileEveryMs?: number; // periodic full check (expunges, flags, folder counts)
  workerIdleMs?: number; // close the on-demand connection after this long unused
  clientExtras?: ClientExtras;
  log?: (msg: string) => void;
};

const QUERY: FetchQueryObject = {
  uid: true,
  flags: true,
  envelope: true,
  bodyStructure: true,
  internalDate: true,
  threadId: true,
  headers: ["list-unsubscribe", "list-unsubscribe-post", "references", "reply-to"],
};
const CHUNK = 200;
const PREVIEW_BYTES = 8 * 1024;
const PREVIEW_BYTES_HTML = 64 * 1024; // HTML-only mail often starts with a lot of CSS
const PREVIEW_CHARS = 4 * 1024;
const MAX_BODY_BYTES = 25 * 1024 * 1024;
const MAX_ATTACHMENT_BYTES = 50 * 1024 * 1024;
// Images embedded in HTML (cid:) are inlined as data: URIs, so the sandboxed email frame can show them without cookies.
const MAX_INLINE_IMAGE_BYTES = 3 * 1024 * 1024;
const MAX_INLINE_TOTAL_BYTES = 10 * 1024 * 1024;

export class AccountSync extends EventEmitter {
  state: SyncState = "stopped";
  lastError: string | null = null;
  lastSyncAt: Date | null = null;

  private watcher?: ImapFlow;
  private worker?: ImapFlow;
  private workerChain: Promise<unknown> = Promise.resolve();
  private workerIdleTimer?: NodeJS.Timeout;
  private reconnectTimer?: NodeJS.Timeout;
  private reconcileTimer?: NodeJS.Timeout;
  private kickTimer?: NodeJS.Timeout;
  private backoffMs = 2_000;
  private stopping = false;
  private inboxRunning = false;
  private inboxPending: "none" | "new" | "full" = "none";
  private previewRunning = false;
  private readonly opts: Required<Omit<AccountSyncOptions, "clientExtras" | "log">> & Pick<AccountSyncOptions, "clientExtras" | "log">;

  constructor(
    readonly accountId: number,
    private store: MailStore,
    opts: AccountSyncOptions = {},
  ) {
    super();
    this.opts = {
      windowDays: 30,
      folderPageSize: 100,
      reconcileEveryMs: 10 * 60_000,
      workerIdleMs: 60_000,
      ...opts,
    };
  }

  // ---------- lifecycle ----------

  start() {
    this.stopping = false;
    void this.connectWatcher();
    this.reconcileTimer = setInterval(() => this.kick("full"), this.opts.reconcileEveryMs);
  }

  async stop() {
    this.stopping = true;
    clearTimeout(this.reconnectTimer);
    clearTimeout(this.kickTimer);
    clearTimeout(this.workerIdleTimer);
    clearInterval(this.reconcileTimer);
    await Promise.allSettled([this.watcher?.logout(), this.worker?.logout()]);
    this.watcher?.close();
    this.worker?.close();
    this.watcher = this.worker = undefined;
    this.setState("stopped");
  }

  /** Resolves once the first INBOX catch-up has finished (or failed). Handy for tests and first-run UI. */
  whenReady(timeoutMs = 60_000): Promise<void> {
    if (this.state === "idle") return Promise.resolve();
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`sync not ready: ${this.lastError ?? this.state}`)), timeoutMs);
      const on = (s: SyncState) => {
        if (s === "idle") {
          clearTimeout(t);
          this.off("state", on);
          resolve();
        }
      };
      this.on("state", on);
    });
  }

  /** Ask for a sync now (e.g. from the UI's refresh button). */
  refresh() {
    this.kick("full");
  }

  private setState(s: SyncState, error?: string | null) {
    const prev = this.state;
    this.state = s;
    if (error !== undefined) this.lastError = error;
    this.emit("state", s);
    if (prev !== s) this.changed();
  }

  private log(msg: string) {
    this.opts.log?.(`[account ${this.accountId}] ${msg}`);
  }

  // ---------- watcher: holds INBOX open with IDLE ----------

  private async connectWatcher() {
    if (this.stopping) return;
    const creds = this.store.creds(this.accountId);
    if (!creds) return;
    this.setState("connecting");
    // Enter IDLE quickly after each command so new mail is pushed within a second or two.
    const client = makeClient(creds, { autoIdleDelay: 1_000, maxIdleTime: 5 * 60_000, ...this.opts.clientExtras });
    this.watcher = client;
    client.on("error", (err: Error) => this.log(`watcher error: ${err.message}`));
    client.on("close", () => {
      if (this.watcher === client) this.watcher = undefined;
      if (!this.stopping) this.scheduleReconnect("connection closed");
    });
    client.on("exists", () => this.kick("new"));
    client.on("expunge", () => this.kick("full"));
    client.on("flags", (ev: { path: string; uid?: number; flags: Set<string> }) => {
      const folder = this.store.folder(this.accountId, ev.path);
      if (folder && ev.uid) {
        this.store.setFlags(folder.id, ev.uid, flagsOf(ev.flags));
        this.changed();
      } else this.kick("full");
    });

    try {
      await client.connect();
      await this.refreshFolderList(client);
      await client.mailboxOpen("INBOX");
      this.backoffMs = 2_000;
      this.inboxPending = "full";
      await this.drainInbox();
      void this.refreshCounts();
    } catch (err) {
      const msg = (err as Error).message ?? String(err);
      this.log(`connect failed: ${msg}`);
      this.store.setAccountStatus(this.accountId, msg, false);
      client.close();
      this.scheduleReconnect(msg);
    }
  }

  private scheduleReconnect(reason: string) {
    if (this.stopping || this.reconnectTimer) return;
    this.setState("error", reason);
    const wait = this.backoffMs;
    this.backoffMs = Math.min(this.backoffMs * 2, 5 * 60_000);
    this.log(`reconnecting in ${wait / 1000}s (${reason})`);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      void this.connectWatcher();
    }, wait);
  }

  /** Coalesce bursts of IDLE events into one catch-up. "full" also reconciles flags and deletions. */
  private kick(kind: "new" | "full") {
    if (kind === "full" || this.inboxPending === "none") this.inboxPending = kind;
    clearTimeout(this.kickTimer);
    this.kickTimer = setTimeout(() => void this.drainInbox(), 250);
  }

  private async drainInbox() {
    if (this.inboxRunning) return;
    this.inboxRunning = true;
    try {
      while (this.inboxPending !== "none") {
        const full = this.inboxPending === "full";
        this.inboxPending = "none";
        const client = this.watcher;
        if (!client?.usable) return;
        this.setState("syncing");
        await this.catchUpInbox(client, full);
        this.changed();
        this.lastSyncAt = new Date();
        this.store.setAccountStatus(this.accountId, null, true);
        this.setState("idle", null);
      }
      void this.fetchPreviews();
    } catch (err) {
      const msg = (err as Error).message ?? String(err);
      this.log(`inbox sync failed: ${msg}`);
      this.store.setAccountStatus(this.accountId, msg, false);
      this.setState("error", msg);
    } finally {
      this.inboxRunning = false;
    }
  }

  private async catchUpInbox(client: ImapFlow, full: boolean) {
    const mb = client.mailbox;
    if (!mb) throw new Error("INBOX not selected");
    let folder = this.store.folder(this.accountId, "INBOX");
    if (!folder) throw new Error("INBOX missing from folder list");
    folder = this.store.checkUidValidity(folder, String(mb.uidValidity));

    // 1. New messages.
    let uids: number[];
    if (folder.last_uid === 0) {
      const since = new Date(Date.now() - this.opts.windowDays * 86_400_000);
      uids = (await client.search({ or: [{ since }, { seen: false }] }, { uid: true })) || [];
    } else {
      uids = ((await client.search({ uid: `${folder.last_uid + 1}:*` }, { uid: true })) || []).filter(
        (u) => u > folder!.last_uid,
      );
    }
    const added = await this.fetchHeaders(client, folder, uids);
    if (added) this.log(`INBOX: +${added}`);

    // 2. Flags + deletions for what we already have.
    if (full) await this.reconcile(client, folder, mb.highestModseq);
    this.store.setFolderSyncState(folder.id, {
      highestModseq: mb.highestModseq !== undefined ? String(mb.highestModseq) : null,
    });
  }

  private async fetchHeaders(client: ImapFlow, folder: FolderRow, uids: number[], advanceLastUid = true): Promise<number> {
    let count = 0;
    for (let i = 0; i < uids.length; i += CHUNK) {
      const chunk = uids.slice(i, i + CHUNK);
      const rows: MessageInsert[] = [];
      for await (const msg of client.fetch(toSequenceSet(chunk), QUERY, { uid: true })) {
        rows.push(toRow(msg, this.accountId, folder.id));
      }
      this.store.upsertMessages(rows);
      if (advanceLastUid) this.store.setFolderSyncState(folder.id, { lastUid: Math.max(0, ...rows.map((r) => r.uid)) });
      count += rows.length;
    }
    if (count) this.emit("messages", { folderId: folder.id, count });
    return count;
  }

  /** Bring flags up to date and drop messages deleted on the server, for the UIDs we cache. */
  private async reconcile(client: ImapFlow, folder: FolderRow, serverModseq?: bigint) {
    const local = this.store.localUids(folder.id);
    if (!local.length) return;
    const set = toSequenceSet(local);

    const present = new Set(((await client.search({ uid: set }, { uid: true })) || []) as number[]);
    const removed = this.store.removeMissing(folder.id, present);
    if (removed) this.log(`${folder.path}: -${removed}`);

    const canDelta = folder.highest_modseq && serverModseq !== undefined;
    if (canDelta && BigInt(folder.highest_modseq!) === serverModseq) return;
    const opts = canDelta ? { uid: true, changedSince: BigInt(folder.highest_modseq!) } : { uid: true };
    for await (const msg of client.fetch(set, { uid: true, flags: true }, opts)) {
      if (msg.flags) this.store.setFlags(folder.id, msg.uid, flagsOf(msg.flags));
    }
  }

  private async refreshFolderList(client: ImapFlow) {
    const list = await client.list();
    this.store.syncFolderList(
      this.accountId,
      list.map((f) => ({ path: f.path, name: f.name, specialUse: f.specialUse, flags: f.flags })),
    );
  }

  // ---------- worker: on-demand operations on any folder ----------

  private withWorker<T>(fn: (c: ImapFlow) => Promise<T>): Promise<T> {
    const run = async () => {
      clearTimeout(this.workerIdleTimer);
      if (!this.worker?.usable) {
        const creds = this.store.creds(this.accountId);
        if (!creds) throw new Error("account not found");
        const c = makeClient(creds, { disableAutoIdle: true, ...this.opts.clientExtras });
        c.on("close", () => {
          if (this.worker === c) this.worker = undefined;
        });
        await c.connect();
        this.worker = c;
      }
      try {
        return await fn(this.worker);
      } finally {
        this.workerIdleTimer = setTimeout(() => {
          const w = this.worker;
          this.worker = undefined;
          void w?.logout().catch(() => w.close());
        }, this.opts.workerIdleMs);
      }
    };
    const p = this.workerChain.then(run, run);
    this.workerChain = p.catch(() => {});
    return p;
  }

  /** Update total/unread counts for every visible folder (STATUS). */
  async refreshCounts() {
    try {
      await this.withWorker(async (c) => {
        for (const f of this.store.visibleFolders(this.accountId)) {
          const st = await c.status(f.path, { messages: true, unseen: true }).catch(() => false as const);
          if (st) this.store.setFolderCounts(f.id, st.messages ?? null, st.unseen ?? null);
        }
      });
    } catch (err) {
      this.log(`refreshCounts failed: ${(err as Error).message}`);
    }
  }

  /** Fetch the newest page of a non-INBOX folder, plus flag/deletion updates for what we have. */
  async syncFolder(folderId: number) {
    const start = this.store.folderById(folderId);
    if (!start || start.account_id !== this.accountId) throw new Error("folder not found");
    await this.withWorker(async (c) => {
      const lock = await c.getMailboxLock(start.path);
      try {
        const mb = c.mailbox;
        if (!mb) throw new Error("folder not selected");
        const folder = this.store.checkUidValidity(start, String(mb.uidValidity));
        let uids: number[] = [];
        if (mb.exists > 0) {
          if (folder.last_uid === 0) {
            const from = Math.max(1, mb.exists - this.opts.folderPageSize + 1);
            for await (const m of c.fetch(`${from}:*`, { uid: true })) uids.push(m.uid);
          } else {
            uids = ((await c.search({ uid: `${folder.last_uid + 1}:*` }, { uid: true })) || []).filter((u) => u > folder.last_uid);
          }
        }
        await this.fetchHeaders(c, folder, uids);
        await this.reconcile(c, folder, mb.highestModseq);
        this.store.setFolderSyncState(folder.id, { highestModseq: mb.highestModseq !== undefined ? String(mb.highestModseq) : null });
        this.store.setFolderCounts(folder.id, mb.exists, null);
      } finally {
        lock.release();
      }
    });
    this.changed();
    void this.fetchPreviews();
  }

  /**
   * Search on the mail server (not just the local cache): Gmail's All Mail with Gmail search syntax,
   * otherwise INBOX, Archive and Sent with IMAP SEARCH. Matching headers are cached; returns message ids, newest first.
   */
  async searchServer(q: { text?: string; from?: string; since?: Date; before?: Date; limit: number }): Promise<number[]> {
    const all = this.store.folderBySpecialUse(this.accountId, "\\All");
    const folders = all
      ? [all]
      : ([
          this.store.folderBySpecialUse(this.accountId, "\\Inbox"),
          this.store.folderBySpecialUse(this.accountId, "\\Archive") ?? this.store.folder(this.accountId, "Archive"),
          this.store.folderBySpecialUse(this.accountId, "\\Sent"),
        ].filter(Boolean) as FolderRow[]);
    const found: Array<{ folderId: number; uid: number }> = [];
    await this.withWorker(async (c) => {
      for (const start of folders) {
        const lock = await c.getMailboxLock(start.path);
        try {
          const mb = c.mailbox;
          if (!mb || mb.exists === 0) continue;
          const folder = this.store.checkUidValidity(start, String(mb.uidValidity));
          const criteria: SearchObject = {};
          if (q.text) Object.assign(criteria, all ? { gmraw: q.text } : { text: q.text });
          if (q.from) criteria.from = q.from;
          if (q.since) criteria.since = q.since;
          if (q.before) criteria.before = q.before;
          if (!Object.keys(criteria).length) criteria.all = true;
          const uids = ((await c.search(criteria, { uid: true })) || []).sort((a, b) => b - a).slice(0, q.limit);
          const have = new Set(this.store.localUids(folder.id));
          // Don't move last_uid: these may be old messages and must not make folder sync skip anything.
          await this.fetchHeaders(c, folder, uids.filter((u) => !have.has(u)), false);
          for (const uid of uids) found.push({ folderId: folder.id, uid });
        } finally {
          lock.release();
        }
      }
    });
    void this.fetchPreviews();
    return this.store.idsFor(found);
  }

  /** Download a short text preview for messages that don't have one yet. */
  async fetchPreviews() {
    if (this.previewRunning) return;
    this.previewRunning = true;
    try {
      for (;;) {
        const todo = this.store.previewTodo(this.accountId, 25);
        if (!todo.length || this.stopping) break;
        await this.withWorker(async (c) => {
          const byFolder = Map.groupBy(todo, (t) => t.path);
          for (const [path, items] of byFolder) {
            const lock = await c.getMailboxLock(path);
            try {
              for (const t of items) {
                const part = t.text_part ?? t.html_part;
                if (!part) {
                  this.store.setPreview(t.id, null, null);
                  continue;
                }
                let text = await downloadText(c, t.uid, part, t.text_part ? PREVIEW_BYTES : PREVIEW_BYTES_HTML).catch(() => null);
                if (text !== null && !t.text_part) text = htmlToText(text);
                const preview = text ? text.slice(0, PREVIEW_CHARS) : null;
                this.store.setPreview(t.id, preview, preview ? makeSnippet(preview) : null);
              }
            } finally {
              lock.release();
            }
          }
        });
        this.changed();
      }
    } catch (err) {
      this.log(`previews failed: ${(err as Error).message}`);
    } finally {
      this.previewRunning = false;
    }
  }

  /** Download and parse the full message, cache text + HTML. */
  async fetchBody(messageId: number) {
    const loc = this.store.messageLocation(messageId);
    if (!loc || loc.account_id !== this.accountId) throw new Error("message not found");
    await this.withWorker(async (c) => {
      const lock = await c.getMailboxLock(loc.path);
      try {
        const structure = await c.fetchOne(String(loc.uid), { bodyStructure: true }, { uid: true });
        const attachments = listAttachments(structure ? (structure.bodyStructure as BodyNode | undefined) : undefined);
        const dl = await c.download(String(loc.uid), undefined, { uid: true, maxBytes: MAX_BODY_BYTES });
        if (!dl.content) throw new Error("message no longer on server");
        const parsed = await simpleParser(dl.content);
        const html = typeof parsed.html === "string" ? embedInlineImages(parsed.html, parsed.attachments) : null;
        const addr = (a: unknown) => (a ? (Array.isArray(a) ? a.map((x) => x.text).join(", ") : (a as { text: string }).text) : null);
        const refs = Array.isArray(parsed.references) ? parsed.references.join(" ") : (parsed.references ?? null);
        const hdr = (k: string) => {
          const v = parsed.headers.get(k);
          return typeof v === "string" ? v : null;
        };
        // mailparser turns List-Unsubscribe into an object; the raw header line is what we store.
        const rawUnsub = parsed.headerLines.find((l) => l.key === "list-unsubscribe")?.line.replace(/^list-unsubscribe:\s*/i, "") ?? null;
        this.store.setBody(messageId, parsed.text ?? (html ? htmlToText(html) : null), html, {
          cc: addr(parsed.cc), bcc: addr(parsed.bcc), replyTo: addr(parsed.replyTo), references: refs,
          listUnsubscribe: rawUnsub, listUnsubscribePost: hdr("list-unsubscribe-post"), attachments,
        });
      } finally {
        lock.release();
      }
    });
  }

  async setSeen(messageId: number, seen: boolean) {
    const loc = this.store.messageLocation(messageId);
    if (!loc || loc.account_id !== this.accountId) throw new Error("message not found");
    await this.withWorker(async (c) => {
      const lock = await c.getMailboxLock(loc.path);
      try {
        const op = seen ? c.messageFlagsAdd.bind(c) : c.messageFlagsRemove.bind(c);
        await op(String(loc.uid), ["\\Seen"], { uid: true });
      } finally {
        lock.release();
      }
    });
    this.store.setFlags(loc.folder_id, loc.uid, { seen, flagged: loc.flagged === 1 });
    this.changed();
  }

  /** Fetch one header for a cached message (for fields added after it was first synced). "" = header absent. */
  async fetchHeader(messageId: number, field: string): Promise<string> {
    const loc = this.store.messageLocation(messageId);
    if (!loc || loc.account_id !== this.accountId) throw new Error("message not found");
    return this.withWorker(async (c) => {
      const lock = await c.getMailboxLock(loc.path);
      try {
        const m = await c.fetchOne(String(loc.uid), { headers: [field] }, { uid: true });
        return (m && parseHeaderBlock(m.headers)[field.toLowerCase()]) || "";
      } finally {
        lock.release();
      }
    });
  }

  /** Download one attachment (a body part, decoded). Refuses parts larger than MAX_ATTACHMENT_BYTES. */
  async downloadPart(messageId: number, part: string): Promise<{ content: Buffer; contentType: string | null }> {
    const loc = this.store.messageLocation(messageId);
    if (!loc || loc.account_id !== this.accountId) throw new Error("message not found");
    return this.withWorker(async (c) => {
      const lock = await c.getMailboxLock(loc.path);
      try {
        const dl = await c.download(String(loc.uid), part, { uid: true, maxBytes: MAX_ATTACHMENT_BYTES + 1 });
        if (!dl.content) throw new Error("attachment not found on the server");
        const chunks: Buffer[] = [];
        let total = 0;
        for await (const chunk of dl.content as AsyncIterable<Buffer>) {
          total += chunk.length;
          if (total > MAX_ATTACHMENT_BYTES) throw new Error("attachment is too large to download here (over 50 MB)");
          chunks.push(chunk);
        }
        return { content: Buffer.concat(chunks), contentType: dl.meta?.contentType ?? null };
      } finally {
        lock.release();
      }
    });
  }

  /** The whole raw message (for reopening drafts). */
  async fetchRaw(messageId: number): Promise<Buffer> {
    const loc = this.store.messageLocation(messageId);
    if (!loc || loc.account_id !== this.accountId) throw new Error("message not found");
    return this.withWorker(async (c) => {
      const lock = await c.getMailboxLock(loc.path);
      try {
        const dl = await c.download(String(loc.uid), undefined, { uid: true, maxBytes: 25 * 1024 * 1024 });
        if (!dl.content) throw new Error("message no longer on server");
        const chunks: Buffer[] = [];
        for await (const ch of dl.content) chunks.push(ch as Buffer);
        return Buffer.concat(chunks);
      } finally {
        lock.release();
      }
    });
  }

  /** Save a draft (raw RFC 5322) to the Drafts folder, then pull it into the cache. Returns its message id. */
  async saveDraft(raw: Buffer, messageIdHeader: string): Promise<number> {
    const drafts = this.store.draftsFolder(this.accountId);
    if (!drafts) throw new Error("this account has no Drafts folder");
    await this.withWorker((c) => c.append(drafts.path, raw, ["\\Draft", "\\Seen"]).then(() => undefined));
    await this.syncFolder(drafts.id);
    const id = this.store.db.prepare("SELECT id FROM messages WHERE folder_id = ? AND message_id = ? ORDER BY uid DESC LIMIT 1").get(drafts.id, messageIdHeader) as { id: number } | undefined;
    if (!id) throw new Error("draft saved but not found afterwards");
    return id.id;
  }

  /** Permanently delete one message on the server (used for drafts) and drop it from the cache. */
  async deleteOnServer(messageId: number) {
    const loc = this.store.messageLocation(messageId);
    if (!loc || loc.account_id !== this.accountId) throw new Error("message not found");
    await this.withWorker(async (c) => {
      const lock = await c.getMailboxLock(loc.path);
      try {
        await c.messageDelete(String(loc.uid), { uid: true });
      } finally {
        lock.release();
      }
    });
    this.store.deleteMessage(messageId);
    void this.refreshCounts();
    this.changed();
  }

  /** Save a sent message (raw RFC 5322) to the Sent folder, marked read. */
  async appendToSent(raw: Buffer) {
    const sent = this.store.sentFolder(this.accountId);
    if (!sent) throw new Error("no Sent folder found");
    await this.withWorker((c) => c.append(sent.path, raw, ["\\Seen"]).then(() => undefined));
  }

  /** Flag the original after replying (\\Answered) or forwarding ($Forwarded). Best effort. */
  async markReplied(messageId: number, kind: "answered" | "forwarded") {
    const loc = this.store.messageLocation(messageId);
    if (!loc || loc.account_id !== this.accountId) return;
    await this.withWorker(async (c) => {
      const lock = await c.getMailboxLock(loc.path);
      try {
        await c.messageFlagsAdd(String(loc.uid), [kind === "answered" ? "\\Answered" : "$Forwarded"], { uid: true });
      } finally {
        lock.release();
      }
    }).catch(() => {});
  }

  /** Move to the Archive folder (Gmail: All Mail; otherwise an "Archive" folder, created if needed). */
  private archivePath() {
    return (
      this.store.folderBySpecialUse(this.accountId, "\\Archive")?.path ??
      this.store.folderBySpecialUse(this.accountId, "\\All")?.path ??
      "Archive"
    );
  }

  async archive(messageId: number) {
    await this.moveMany([messageId], this.archivePath(), true);
  }

  /** Archive several messages of this account (one IMAP MOVE per source folder). */
  async archiveMany(messageIds: number[]) {
    return this.moveMany(messageIds, this.archivePath(), true);
  }

  /** Move messages to another folder of the same account (drag and drop, multi-select). */
  async move(messageIds: number | number[], folderId: number) {
    const f = this.store.folderById(folderId);
    if (!f || f.account_id !== this.accountId) throw new Error("folder not found in this account");
    const n = await this.moveMany(Array.isArray(messageIds) ? messageIds : [messageIds], f.path, false);
    // Refresh the target in the background so the messages show up there promptly.
    void this.syncFolder(f.id).catch(() => {});
    return n;
  }

  /** Where blocked mail goes in this account: its Junk (spam), Trash or Archive folder (created if missing). */
  blockTarget(action: "junk" | "trash" | "archive"): string {
    if (action === "archive") return this.archivePath();
    const named = (...names: string[]) =>
      names.map((n) => (this.store.folder(this.accountId, n) ? n : null)).find(Boolean) ?? null;
    if (action === "trash") return this.store.folderBySpecialUse(this.accountId, "\\Trash")?.path ?? named("Trash", "Deleted Items", "Deleted Messages") ?? "Trash";
    return this.store.folderBySpecialUse(this.accountId, "\\Junk")?.path ?? named("Junk", "Spam", "Junk E-mail", "Junk Email") ?? "Junk";
  }

  /** This account's spam folder, if it has one (special-use \\Junk, else a commonly named folder). */
  junkPath(): string | null {
    return this.store.folderBySpecialUse(this.accountId, "\\Junk")?.path ?? (["Junk", "Spam", "Junk E-mail", "Junk Email"].find((n) => this.store.folder(this.accountId, n)) ?? null);
  }

  /**
   * UIDs in `path` on the server whose sender matches: SEARCH FROM `token` (a substring match), then each hit is checked
   * exactly with `match` against the envelope's From address.
   */
  async folderUidsFrom(path: string, token: string, match: (from: string) => boolean): Promise<number[]> {
    return this.withWorker(async (c) => {
      const lock = await c.getMailboxLock(path);
      try {
        const found = ((await c.search({ from: token }, { uid: true })) || []).slice(-5000);
        if (!found.length) return [];
        const out: number[] = [];
        for await (const m of c.fetch(toSequenceSet(found), { uid: true, envelope: true }, { uid: true })) {
          const from = m.envelope?.from?.[0]?.address;
          if (from && match(from)) out.push(m.uid);
        }
        return out;
      } finally {
        lock.release();
      }
    });
  }

  /** Move messages (by UID) from `path` to `target`, marked read, creating the folder if needed. Drops them from the cache. */
  async moveUids(path: string, uids: number[], target: string): Promise<void> {
    if (!uids.length || path === target) return;
    const source = this.store.folder(this.accountId, path);
    await this.withWorker(async (c) => {
      await this.ensureFolder(c, target);
      const lock = await c.getMailboxLock(path);
      try {
        const set = toSequenceSet([...uids].sort((a, b) => a - b));
        await c.messageFlagsAdd(set, ["\\Seen"], { uid: true });
        const res = await c.messageMove(set, target, { uid: true });
        if (!res) throw new Error("move failed");
      } finally {
        lock.release();
      }
    });
    if (source) {
      const keep = new Set(this.store.localUids(source.id).filter((u) => !uids.includes(u)));
      this.store.removeMissing(source.id, keep);
    }
    this.changed();
  }

  private async ensureFolder(c: ImapFlow, target: string) {
    if (this.store.folder(this.accountId, target)) return;
    await c.mailboxCreate(target).catch(() => {}); // may already exist but be unlisted
    const list = await c.list();
    this.store.syncFolderList(this.accountId, list.map((f) => ({ path: f.path, name: f.name, specialUse: f.specialUse, flags: f.flags })));
  }

  private async moveMany(messageIds: number[], target: string, create: boolean): Promise<number> {
    const bySource = new Map<string, { uid: number; id: number }[]>();
    for (const id of messageIds) {
      const loc = this.store.messageLocation(id);
      if (!loc || loc.account_id !== this.accountId) throw new Error(`message ${id} not found in this account`);
      if (loc.path === target) continue;
      bySource.set(loc.path, [...(bySource.get(loc.path) ?? []), { uid: loc.uid, id }]);
    }
    if (!bySource.size) return 0;
    let moved = 0;
    await this.withWorker(async (c) => {
      if (create) await this.ensureFolder(c, target);
      for (const [path, msgs] of bySource) {
        const lock = await c.getMailboxLock(path);
        try {
          const res = await c.messageMove(msgs.map((m) => m.uid).join(","), target, { uid: true });
          if (!res) throw new Error("move failed");
        } finally {
          lock.release();
        }
        for (const m of msgs) this.store.deleteMessage(m.id);
        moved += msgs.length;
      }
    });
    this.changed();
    return moved;
  }

  /** Tell listeners (the UI's live stream) that cached mail changed. */
  private changed() {
    this.emit("changed", this.accountId);
  }
}

// ---------- helpers ----------

/** Replace cid: references with data: URIs for the message's own embedded images (size-capped). */
export function embedInlineImages(html: string, parts: Array<{ cid?: string; contentType: string; content: Buffer; size?: number }>): string {
  let budget = MAX_INLINE_TOTAL_BYTES;
  let out = html;
  for (const p of parts) {
    if (!p.cid || !p.contentType.toLowerCase().startsWith("image/") || p.contentType.toLowerCase().includes("svg")) continue;
    if (p.content.length > MAX_INLINE_IMAGE_BYTES || p.content.length > budget) continue;
    const cid = p.cid.replace(/^<|>$/g, "");
    const re = new RegExp(`cid:${cid.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "gi");
    if (!re.test(out)) continue;
    budget -= p.content.length;
    out = out.replace(re, `data:${p.contentType.toLowerCase()};base64,${p.content.toString("base64")}`);
  }
  return out;
}

function flagsOf(flags: Set<string>) {
  return { seen: flags.has("\\Seen"), flagged: flags.has("\\Flagged") };
}

function toRow(msg: FetchMessageObject, accountId: number, folderId: number): MessageInsert {
  const env = msg.envelope ?? {};
  const headers = parseHeaderBlock(msg.headers);
  const parts = findTextParts(msg.bodyStructure as BodyNode | undefined);
  const from = env.from?.[0];
  return {
    accountId,
    folderId,
    uid: msg.uid,
    messageId: env.messageId ?? null,
    threadId: threadKey({
      gmailThreadId: msg.threadId,
      references: headers["references"],
      inReplyTo: env.inReplyTo,
      messageId: env.messageId,
    }),
    fromName: from?.name || null,
    fromAddr: from?.address ?? null,
    toAddrs: formatAddresses(env.to),
    subject: env.subject ?? null,
    date: toIso(env.date) ?? toIso(msg.internalDate),
    internalDate: toIso(msg.internalDate),
    seen: msg.flags?.has("\\Seen") ?? false,
    flagged: msg.flags?.has("\\Flagged") ?? false,
    hasAttachments: parts.hasAttachments,
    listUnsubscribe: headers["list-unsubscribe"] ?? null,
    textPart: parts.text ?? null,
    htmlPart: parts.html ?? null,
    ccAddrs: formatAddresses(env.cc),
    bccAddrs: formatAddresses(env.bcc),
    replyTo: formatAddresses(env.replyTo) ?? null,
    referencesHdr: headers["references"] ?? null,
    listUnsubscribePost: headers["list-unsubscribe-post"] ?? null,
  };
}

async function downloadText(c: ImapFlow, uid: number, part: string, maxBytes: number): Promise<string> {
  const dl = await c.download(String(uid), part, { uid: true, maxBytes });
  if (!dl.content) return "";
  const chunks: Buffer[] = [];
  for await (const chunk of dl.content) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}
