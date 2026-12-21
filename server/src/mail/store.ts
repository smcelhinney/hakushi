import type { AttachmentInfo } from "./mime.js";
import type { DB } from "../db.js";
import type { Vault } from "../crypto.js";
import type { ImapCredentials } from "../imap/test-connection.js";

export type FolderRow = {
  id: number;
  account_id: number;
  path: string;
  name: string;
  special_use: string | null;
  hidden: number;
  uidvalidity: string | null;
  last_uid: number;
  highest_modseq: string | null;
  total: number | null;
  unseen: number | null;
  synced_at: string | null;
};

export type MessageInsert = {
  accountId: number;
  folderId: number;
  uid: number;
  messageId: string | null;
  threadId: string | null;
  fromName: string | null;
  fromAddr: string | null;
  toAddrs: string | null;
  subject: string | null;
  date: string | null;
  internalDate: string | null;
  seen: boolean;
  flagged: boolean;
  hasAttachments: boolean;
  listUnsubscribe: string | null;
  textPart: string | null;
  htmlPart: string | null;
  ccAddrs?: string | null;
  /** Only present on your own sent mail in practice; the API shows it only for that. */
  bccAddrs?: string | null;
  replyTo?: string | null;
  referencesHdr?: string | null;
  listUnsubscribePost?: string | null;
};

export type ListedFolder = { path: string; name: string; specialUse?: string; flags: Set<string> };

const HIDDEN_SPECIAL = new Set(["\\All"]);
const HIDDEN_FLAGS = ["\\Noselect", "\\NonExistent"];

export class MailStore {
  constructor(
    readonly db: DB,
    private vault: Vault,
  ) {}

  accountIds(): number[] {
    return (this.db.prepare("SELECT id FROM accounts ORDER BY id").all() as { id: number }[]).map((r) => r.id);
  }

  creds(accountId: number): ImapCredentials | null {
    const r = this.db
      .prepare("SELECT imap_host, imap_port, imap_secure, username, password_enc FROM accounts WHERE id = ?")
      .get(accountId) as
      | { imap_host: string; imap_port: number; imap_secure: number; username: string; password_enc: string }
      | undefined;
    if (!r) return null;
    return {
      host: r.imap_host,
      port: r.imap_port,
      secure: r.imap_secure === 1,
      username: r.username,
      password: this.vault.decrypt(r.password_enc),
    };
  }

  setAccountStatus(accountId: number, error: string | null, synced: boolean) {
    this.db
      .prepare(
        `UPDATE accounts SET last_error = ?, last_sync_at = CASE WHEN ? THEN datetime('now') ELSE last_sync_at END WHERE id = ?`,
      )
      .run(error, synced ? 1 : 0, accountId);
  }

  /** Mirror the server's folder list. Removes folders that no longer exist. */
  syncFolderList(accountId: number, list: ListedFolder[]) {
    const upsert = this.db.prepare(
      `INSERT INTO folders (account_id, path, name, special_use, hidden) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (account_id, path) DO UPDATE SET name = excluded.name, special_use = excluded.special_use, hidden = excluded.hidden`,
    );
    this.db.transaction(() => {
      for (const f of list) {
        const special = f.path.toUpperCase() === "INBOX" ? "\\Inbox" : (f.specialUse ?? null);
        const hidden = (special && HIDDEN_SPECIAL.has(special)) || HIDDEN_FLAGS.some((fl) => f.flags.has(fl));
        upsert.run(accountId, f.path, f.name, special, hidden ? 1 : 0);
      }
      const keep = new Set(list.map((f) => f.path));
      for (const row of this.db.prepare("SELECT id, path FROM folders WHERE account_id = ?").all(accountId) as {
        id: number;
        path: string;
      }[]) {
        if (!keep.has(row.path)) this.db.prepare("DELETE FROM folders WHERE id = ?").run(row.id);
      }
    })();
  }

  folder(accountId: number, path: string): FolderRow | undefined {
    return this.db.prepare("SELECT * FROM folders WHERE account_id = ? AND path = ?").get(accountId, path) as
      | FolderRow
      | undefined;
  }

  folderById(id: number): FolderRow | undefined {
    return this.db.prepare("SELECT * FROM folders WHERE id = ?").get(id) as FolderRow | undefined;
  }

  folderBySpecialUse(accountId: number, special: string): FolderRow | undefined {
    return this.db.prepare("SELECT * FROM folders WHERE account_id = ? AND special_use = ?").get(accountId, special) as
      | FolderRow
      | undefined;
  }

  visibleFolders(accountId: number): FolderRow[] {
    return this.db.prepare("SELECT * FROM folders WHERE account_id = ? AND hidden = 0 ORDER BY path").all(accountId) as FolderRow[];
  }

  /** If UIDVALIDITY changed, every cached UID is meaningless: drop the folder's messages. */
  checkUidValidity(folder: FolderRow, uidValidity: string): FolderRow {
    if (folder.uidvalidity === uidValidity) return folder;
    this.db.transaction(() => {
      this.db.prepare("DELETE FROM messages WHERE folder_id = ?").run(folder.id);
      this.db
        .prepare("UPDATE folders SET uidvalidity = ?, last_uid = 0, highest_modseq = NULL WHERE id = ?")
        .run(uidValidity, folder.id);
    })();
    return this.folderById(folder.id)!;
  }

  setFolderSyncState(folderId: number, s: { lastUid?: number; highestModseq?: string | null }) {
    if (s.lastUid !== undefined) {
      this.db.prepare("UPDATE folders SET last_uid = MAX(last_uid, ?) WHERE id = ?").run(s.lastUid, folderId);
    }
    if (s.highestModseq !== undefined) {
      this.db.prepare("UPDATE folders SET highest_modseq = ? WHERE id = ?").run(s.highestModseq, folderId);
    }
    this.db.prepare("UPDATE folders SET synced_at = datetime('now') WHERE id = ?").run(folderId);
  }

  setFolderCounts(folderId: number, total: number | null, unseen: number | null) {
    this.db.prepare("UPDATE folders SET total = ?, unseen = ? WHERE id = ?").run(total, unseen, folderId);
  }

  upsertMessages(rows: MessageInsert[]) {
    const stmt = this.db.prepare(
      `INSERT INTO messages (account_id, folder_id, uid, message_id, thread_id, from_name, from_addr, to_addrs,
         subject, date, internal_date, seen, flagged, has_attachments, list_unsubscribe, text_part, html_part, cc_addrs, bcc_addrs, reply_to, references_hdr, list_unsubscribe_post)
       VALUES (@accountId, @folderId, @uid, @messageId, @threadId, @fromName, @fromAddr, @toAddrs,
         @subject, @date, @internalDate, @seen, @flagged, @hasAttachments, @listUnsubscribe, @textPart, @htmlPart, @ccAddrs, @bccAddrs, @replyTo, @referencesHdr, @listUnsubscribePost)
       ON CONFLICT (folder_id, uid) DO UPDATE SET seen = excluded.seen, flagged = excluded.flagged`,
    );
    this.db.transaction(() => {
      for (const r of rows) {
        stmt.run({ ccAddrs: null, bccAddrs: null, replyTo: null, referencesHdr: null, listUnsubscribePost: null, ...r, seen: r.seen ? 1 : 0, flagged: r.flagged ? 1 : 0, hasAttachments: r.hasAttachments ? 1 : 0 });
      }
    })();
  }

  setFlags(folderId: number, uid: number, flags: { seen: boolean; flagged: boolean }) {
    this.db
      .prepare("UPDATE messages SET seen = ?, flagged = ? WHERE folder_id = ? AND uid = ?")
      .run(flags.seen ? 1 : 0, flags.flagged ? 1 : 0, folderId, uid);
  }

  localUids(folderId: number): number[] {
    return (this.db.prepare("SELECT uid FROM messages WHERE folder_id = ? ORDER BY uid").all(folderId) as { uid: number }[]).map(
      (r) => r.uid,
    );
  }

  /** Delete cached messages whose UIDs the server no longer has. */
  removeMissing(folderId: number, present: Set<number>): number {
    const gone = this.localUids(folderId).filter((u) => !present.has(u));
    const del = this.db.prepare("DELETE FROM messages WHERE folder_id = ? AND uid = ?");
    this.db.transaction(() => gone.forEach((u) => del.run(folderId, u)))();
    return gone.length;
  }

  /** Message ids for (folder, uid) pairs, newest first. */
  idsFor(pairs: Array<{ folderId: number; uid: number }>): number[] {
    if (!pairs.length) return [];
    const stmt = this.db.prepare("SELECT id, date FROM messages WHERE folder_id = ? AND uid = ?");
    const rows = pairs.map((p) => stmt.get(p.folderId, p.uid) as { id: number; date: string | null } | undefined).filter(Boolean) as {
      id: number;
      date: string | null;
    }[];
    return rows.sort((a, b) => (b.date ?? "").localeCompare(a.date ?? "")).map((r) => r.id);
  }

  deleteMessage(id: number) {
    this.db.prepare("DELETE FROM messages WHERE id = ?").run(id);
  }

  /** Messages still waiting for a text preview. Unread first, newest first. */
  previewTodo(accountId: number, limit: number) {
    return this.db
      .prepare(
        `SELECT m.id, m.uid, m.text_part, m.html_part, f.path FROM messages m JOIN folders f ON f.id = m.folder_id
         WHERE m.account_id = ? AND m.preview_fetched = 0 ORDER BY m.seen, m.date DESC LIMIT ?`,
      )
      .all(accountId, limit) as { id: number; uid: number; text_part: string | null; html_part: string | null; path: string }[];
  }

  setPreview(id: number, preview: string | null, snippet: string | null) {
    this.db.prepare("UPDATE messages SET preview = ?, snippet = ?, preview_fetched = 1 WHERE id = ?").run(preview, snippet, id);
  }

  setBody(
    id: number,
    text: string | null,
    html: string | null,
    extra: { cc?: string | null; bcc?: string | null; replyTo?: string | null; references?: string | null; listUnsubscribe?: string | null; listUnsubscribePost?: string | null; attachments?: AttachmentInfo[] } = {},
  ) {
    this.db
      .prepare(
        `UPDATE messages SET body_text = ?, body_html = ?, body_fetched = 1,
           cc_addrs = COALESCE(cc_addrs, ?), bcc_addrs = COALESCE(bcc_addrs, ?), reply_to = COALESCE(reply_to, ?), references_hdr = COALESCE(references_hdr, ?),
           list_unsubscribe = COALESCE(list_unsubscribe, ?), list_unsubscribe_post = COALESCE(list_unsubscribe_post, ?),
           attachments_json = COALESCE(?, attachments_json), has_attachments = COALESCE(?, has_attachments) WHERE id = ?`,
      )
      .run(
        text, html, extra.cc ?? null, extra.bcc ?? null, extra.replyTo ?? null, extra.references ?? null, extra.listUnsubscribe ?? null, extra.listUnsubscribePost ?? null,
        extra.attachments ? JSON.stringify(extra.attachments) : null,
        extra.attachments ? (extra.attachments.some((a) => !a.inline) ? 1 : 0) : null,
        id,
      );
  }

  /** The Drafts folder: special-use \\Drafts, else one named "Drafts". */
  draftsFolder(accountId: number): FolderRow | undefined {
    return (
      this.folderBySpecialUse(accountId, "\\Drafts") ??
      (this.db.prepare("SELECT * FROM folders WHERE account_id = ? AND lower(name) = 'drafts' ORDER BY id LIMIT 1").get(accountId) as FolderRow | undefined)
    );
  }

  /** The Sent folder: special-use \\Sent, else a commonly named one. */
  sentFolder(accountId: number): FolderRow | undefined {
    return (
      this.folderBySpecialUse(accountId, "\\Sent") ??
      (this.db
        .prepare("SELECT * FROM folders WHERE account_id = ? AND lower(name) IN ('sent', 'sent messages', 'sent items', 'sent mail') ORDER BY id LIMIT 1")
        .get(accountId) as FolderRow | undefined)
    );
  }

  messageLocation(id: number) {
    return this.db
      .prepare(
        `SELECT m.id, m.uid, m.account_id, m.folder_id, m.seen, m.flagged, m.body_fetched, f.path, f.special_use
         FROM messages m JOIN folders f ON f.id = m.folder_id WHERE m.id = ?`,
      )
      .get(id) as
      | {
          id: number;
          uid: number;
          account_id: number;
          folder_id: number;
          seen: number;
          flagged: number;
          body_fetched: number;
          path: string;
          special_use: string | null;
        }
      | undefined;
  }
}

/** Compress sorted UIDs into an IMAP sequence set: [1,2,3,7,9,10] → "1:3,7,9:10". */
export function toSequenceSet(uids: number[]): string {
  const sorted = [...new Set(uids)].sort((a, b) => a - b);
  const parts: string[] = [];
  for (let i = 0; i < sorted.length; ) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j]! + 1) j++;
    parts.push(i === j ? `${sorted[i]}` : `${sorted[i]}:${sorted[j]}`);
    i = j + 1;
  }
  return parts.join(",");
}
