import type { AttachmentInfo } from "../mail/mime.js";
import { Hono } from "hono";
import { z } from "zod";
import type { DB } from "../db.js";
import type { SyncControl } from "../mail/sync-manager.js";
import type { MailStore } from "../mail/store.js";
import { ImageAllowlist, siteOf } from "../mail/images.js";
import { oneClickUnsubscribe, parseUnsubscribe } from "../mail/unsubscribe.js";

type ListRow = {
  id: number;
  account_id: number;
  account_name: string;
  account_colour: string | null;
  folder_id: number;
  thread_id: string | null;
  from_name: string | null;
  from_addr: string | null;
  to_addrs: string | null;
  subject: string | null;
  date: string | null;
  snippet: string | null;
  seen: number;
  flagged: number;
  has_attachments: number;
  list_unsubscribe: string | null;
  t_category: string | null;
  t_is_spam: number | null;
  t_spam_prob: number | null;
  t_needs_reply: number | null;
  t_summary: string | null;
  t_mentioned_date: string | null;
};

const LIST_SELECT = `
  SELECT m.id, m.account_id, a.name AS account_name, a.colour AS account_colour, m.folder_id, m.thread_id,
         m.from_name, m.from_addr, m.to_addrs, m.subject, m.date, m.snippet, m.seen, m.flagged, m.has_attachments,
         m.list_unsubscribe,
         t.category AS t_category, t.is_spam AS t_is_spam, t.spam_prob AS t_spam_prob,
         t.needs_reply AS t_needs_reply, t.summary AS t_summary, t.mentioned_date AS t_mentioned_date
  FROM messages m
  JOIN accounts a ON a.id = m.account_id
  JOIN folders f ON f.id = m.folder_id
  LEFT JOIN triage t ON t.message_id = m.id`;

const toItem = (r: ListRow) => ({
  id: r.id,
  accountId: r.account_id,
  accountName: r.account_name,
  accountColour: r.account_colour,
  folderId: r.folder_id,
  threadId: r.thread_id,
  from: { name: r.from_name, address: r.from_addr },
  to: r.to_addrs,
  subject: r.subject,
  date: r.date,
  snippet: r.snippet,
  seen: r.seen === 1,
  flagged: r.flagged === 1,
  hasAttachments: r.has_attachments === 1,
  isList: !!r.list_unsubscribe,
  triage:
    r.t_category === null && r.t_is_spam === null
      ? null
      : {
          category: r.t_category,
          isSpam: r.t_is_spam === null ? null : r.t_is_spam === 1,
          spamProb: r.t_spam_prob,
          needsReply: r.t_needs_reply === null ? null : r.t_needs_reply === 1,
          summary: r.t_summary,
          mentionedDate: r.t_mentioned_date,
        },
});

// Inbox tabs, driven by AI triage. Untriaged mail only shows under "all".
const NOT_SPAM = "COALESCE(t.is_spam, 0) = 0";
const TABS = {
  all: "1 = 1",
  people: `t.category = 'people' AND ${NOT_SPAM}`,
  reply: `t.needs_reply = 1 AND ${NOT_SPAM}`,
  updates: `t.category IN ('notification', 'receipt', 'booking') AND ${NOT_SPAM}`,
  newsletters: `t.category IN ('newsletter', 'marketing') AND ${NOT_SPAM}`,
  spam: "t.is_spam = 1",
} as const;
const TAB_NAMES = Object.keys(TABS) as Array<keyof typeof TABS>;

// Cursor = "<iso date>|<id>" of the last item on the previous page.
const Page = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  before: z
    .string()
    .regex(/^[^|]+\|\d+$/)
    .optional(),
});

function pageClause(before: string | undefined): { sql: string; args: unknown[] } {
  if (!before) return { sql: "", args: [] };
  const [date, id] = before.split("|");
  return { sql: " AND (m.date < ? OR (m.date = ? AND m.id < ?))", args: [date, date, Number(id)] };
}

function withCursor(items: ReturnType<typeof toItem>[], limit: number) {
  const last = items.at(-1);
  return { items, next: items.length === limit && last ? `${last.date}|${last.id}` : null };
}

function attachmentsOf(json: string | null): AttachmentInfo[] {
  if (!json) return [];
  try {
    return JSON.parse(json) as AttachmentInfo[];
  } catch {
    return [];
  }
}

export function mailRoutes(deps: { db: DB; store: MailStore; sync: SyncControl }) {
  const { db, store, sync } = deps;
  const app = new Hono();
  const images = new ImageAllowlist(db);
  const unsubState = (from: string | null) =>
    from
      ? ((db.prepare("SELECT method, status, at FROM unsubscribes WHERE sender = ?").get(from.toLowerCase()) as { method: string; status: string; at: string } | undefined) ?? null)
      : null;
  const recordUnsub = (from: string | null, method: string, status: "done" | "requested") => {
    if (!from) return;
    // Never downgrade a confirmed one-click unsubscribe to "requested".
    db.prepare(
      `INSERT INTO unsubscribes (sender, method, status) VALUES (?, ?, ?)
       ON CONFLICT (sender) DO UPDATE SET method = excluded.method, at = datetime('now'),
         status = CASE WHEN unsubscribes.status = 'done' AND excluded.status = 'requested' THEN 'done' ELSE excluded.status END`,
    ).run(from.toLowerCase(), method, status);
  };

  const syncFor = (accountId: number) => {
    const s = sync.get(accountId);
    if (!s) throw new HttpError(503, "account is not syncing");
    return s;
  };

  /** Unified inbox: INBOX of every account. Unread only unless ?all=1. ?tab= filters by AI category. */
  app.get("/inbox", (c) => {
    const q = Page.extend({
      all: z.enum(["0", "1"]).default("0"),
      account: z.coerce.number().int().optional(),
      tab: z.enum(TAB_NAMES).default("all"),
    }).safeParse(c.req.query());
    if (!q.success) return c.json({ error: "invalid", issues: q.error.issues }, 400);
    const { limit, before, all, account, tab } = q.data;
    const page = pageClause(before);
    const base = `f.special_use = '\\Inbox' AND COALESCE(m.blocked, 0) = 0 ${all === "1" ? "" : "AND m.seen = 0"} ${account ? "AND m.account_id = ?" : ""}`;
    const baseArgs = account ? [account] : [];
    const rows = db
      .prepare(`${LIST_SELECT} WHERE ${base} AND ${TABS[tab]} ${page.sql} ORDER BY m.date DESC, m.id DESC LIMIT ?`)
      .all(...baseArgs, ...page.args, limit) as ListRow[];
    const unread = (
      db
        .prepare(`SELECT count(*) n FROM messages m JOIN folders f ON f.id = m.folder_id WHERE f.special_use = '\\Inbox' AND COALESCE(m.blocked, 0) = 0 AND m.seen = 0`)
        .get() as { n: number }
    ).n;
    const counts = db
      .prepare(
        `SELECT ${TAB_NAMES.map((t) => `SUM(CASE WHEN ${TABS[t]} THEN 1 ELSE 0 END) AS "${t}"`).join(", ")}
         FROM messages m JOIN folders f ON f.id = m.folder_id LEFT JOIN triage t ON t.message_id = m.id WHERE ${base}`,
      )
      .get(...baseArgs) as Record<string, number | null>;
    const tabs = Object.fromEntries(TAB_NAMES.map((t) => [t, counts[t] ?? 0]));
    return c.json({ unread, tabs, ...withCursor(rows.map(toItem), limit) });
  });

  /** Sidebar: accounts with their visible folders. */
  app.get("/folders", (c) => {
    const accounts = db.prepare("SELECT id, name, email, colour FROM accounts ORDER BY id").all() as {
      id: number;
      name: string;
      email: string;
      colour: string | null;
    }[];
    const localUnread = db.prepare("SELECT folder_id, count(*) n FROM messages WHERE seen = 0 AND blocked = 0 GROUP BY folder_id").all() as {
      folder_id: number;
      n: number;
    }[];
    const unreadByFolder = new Map(localUnread.map((r) => [r.folder_id, r.n]));
    const status = new Map(sync.status().map((s) => [s.accountId, s]));
    return c.json(
      accounts.map((a) => ({
        ...a,
        sync: status.get(a.id) ?? null,
        drafts: (db.prepare("SELECT count(*) n FROM local_drafts WHERE account_id = ? AND sync_status != 'deleting'").get(a.id) as { n: number }).n,
        folders: store.visibleFolders(a.id).map((f) => ({
          id: f.id,
          path: f.path,
          name: f.name,
          specialUse: f.special_use,
          total: f.total,
          // INBOX: what we cache is authoritative. Others: server STATUS count.
          unread: f.special_use === "\\Inbox" ? (unreadByFolder.get(f.id) ?? 0) : f.unseen,
        })),
      })),
    );
  });

  /** Messages in one folder. Syncs the folder from the server on first open or with ?refresh=1. */
  app.get("/folders/:id{[0-9]+}/messages", async (c) => {
    const q = Page.extend({ refresh: z.enum(["0", "1"]).default("0") }).safeParse(c.req.query());
    if (!q.success) return c.json({ error: "invalid", issues: q.error.issues }, 400);
    const folder = store.folderById(Number(c.req.param("id")));
    if (!folder || folder.hidden) return c.json({ error: "not found" }, 404);
    if (folder.special_use !== "\\Inbox" && (q.data.refresh === "1" || !folder.synced_at)) {
      await syncFor(folder.account_id).syncFolder(folder.id);
    }
    const page = pageClause(q.data.before);
    const rows = db
      .prepare(`${LIST_SELECT} WHERE m.folder_id = ? AND COALESCE(m.blocked, 0) = 0 ${page.sql} ORDER BY m.date DESC, m.id DESC LIMIT ?`)
      .all(folder.id, ...page.args, q.data.limit) as ListRow[];
    return c.json(withCursor(rows.map(toItem), q.data.limit));
  });

  /**
   * Bcc of a message you sent: what we recorded when sending it, else a Bcc header in its Sent copy.
   * Never for mail you received: a Bcc header there isn't meant for you.
   */
  const sentBcc = (row: ListRow, messageId: string | null, header: string | null): string | null => {
    if (messageId) {
      const kept = db.prepare("SELECT bcc FROM sent_bcc WHERE account_id = ? AND message_id = ?").pluck().get(row.account_id, messageId) as string | undefined;
      if (kept) return kept;
    }
    if (!header) return null;
    const own = db
      .prepare(
        `SELECT 1 FROM messages m JOIN accounts a ON a.id = m.account_id JOIN folders f ON f.id = m.folder_id
         WHERE m.id = ? AND (f.special_use = '\\Sent' OR lower(m.from_addr) = lower(a.email))`,
      )
      .get(row.id);
    return own ? header : null;
  };

  /** One message with its body. Downloads and caches the body the first time. */
  app.get("/messages/:id{[0-9]+}", async (c) => {
    const id = Number(c.req.param("id"));
    const loc = store.messageLocation(id);
    if (!loc) return c.json({ error: "not found" }, 404);
    // Fetch the body on first open; also once for messages cached before attachments were recorded.
    const known = db.prepare("SELECT attachments_json FROM messages WHERE id = ?").get(id) as { attachments_json: string | null };
    if (!loc.body_fetched) await syncFor(loc.account_id).fetchBody(id);
    else if (known.attachments_json === null) {
      // Best effort: if the account is offline, show the cached body without an attachment list.
      await Promise.resolve().then(() => syncFor(loc.account_id).fetchBody(id)).catch(() => {});
    }
    const row = db.prepare(`${LIST_SELECT} WHERE m.id = ?`).get(id) as ListRow;
    // Messages cached before we recorded List-Unsubscribe-Post: look it up once ("" = sender has no one-click).
    const unsubRow = db.prepare("SELECT list_unsubscribe, list_unsubscribe_post FROM messages WHERE id = ?").get(id) as { list_unsubscribe: string | null; list_unsubscribe_post: string | null };
    if (unsubRow.list_unsubscribe && unsubRow.list_unsubscribe_post === null) {
      const v = await sync.get(loc.account_id)?.fetchHeader(id, "list-unsubscribe-post").catch(() => null);
      if (v !== null && v !== undefined) db.prepare("UPDATE messages SET list_unsubscribe_post = ? WHERE id = ?").run(v, id);
    }
    const body = db.prepare("SELECT body_text, body_html, message_id, list_unsubscribe, list_unsubscribe_post, attachments_json, cc_addrs, bcc_addrs FROM messages WHERE id = ?").get(id) as {
      attachments_json: string | null;
      cc_addrs: string | null;
      bcc_addrs: string | null;
      body_text: string | null;
      body_html: string | null;
      message_id: string | null;
      list_unsubscribe: string | null;
      list_unsubscribe_post: string | null;
    };
    // body_html is raw and UNSAFE. The UI must render it sanitised in a sandboxed iframe.
    return c.json({
      ...toItem(row),
      messageId: body.message_id,
      bodyText: body.body_text,
      bodyHtml: body.body_html,
      cc: body.cc_addrs,
      bcc: sentBcc(row, body.message_id, body.bcc_addrs),
      senderSite: siteOf(row.from_addr),
      imagesAllowed: images.allows(row.from_addr),
      unsubscribe: parseUnsubscribe(body.list_unsubscribe, body.list_unsubscribe_post),
      unsubscribed: unsubState(row.from_addr),
      // Real attachments only; embedded images are already inside bodyHtml.
      attachments: attachmentsOf(body.attachments_json).filter((a) => !a.inline).map(({ part, filename, mime, size }) => ({ part, filename, mime, size })),
    });
  });

  /**
   * Download an attachment. ?inline=1 shows images and PDFs in the browser (sandboxed); everything else always downloads,
   * so an HTML or SVG attachment can never run in the app's origin.
   */
  app.get("/messages/:id{[0-9]+}/attachments/:part{[0-9.]+}", async (c) => {
    const id = Number(c.req.param("id"));
    const part = c.req.param("part");
    if (!/^[0-9]+(\.[0-9]+)*$/.test(part)) return c.json({ error: "bad part" }, 400);
    const loc = store.messageLocation(id);
    if (!loc) return c.json({ error: "not found" }, 404);
    const row = db.prepare("SELECT attachments_json FROM messages WHERE id = ?").get(id) as { attachments_json: string | null };
    const att = attachmentsOf(row.attachments_json).find((a) => a.part === part);
    if (!att) return c.json({ error: "attachment not found" }, 404);
    let file: { content: Buffer; contentType: string | null };
    try {
      file = await syncFor(loc.account_id).downloadPart(id, part);
    } catch (err) {
      return c.json({ error: (err as Error).message }, 502);
    }
    const previewable = /^(image\/(png|jpeg|gif|webp|avif)|application\/pdf)$/.test(att.mime);
    const inline = c.req.query("inline") === "1" && previewable;
    const ascii = att.filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
    return new Response(new Uint8Array(file.content), {
      headers: {
        "Content-Type": previewable ? att.mime : "application/octet-stream",
        "Content-Length": String(file.content.length),
        "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(att.filename)}`,
        "X-Content-Type-Options": "nosniff",
        // Images render in a sandboxed document; Chrome won't show a PDF under a sandbox CSP, and a PDF can't run page script anyway.
        ...(att.mime === "application/pdf" ? {} : { "Content-Security-Policy": "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox" }),
        "Cache-Control": "private, max-age=3600",
      },
    });
  });

  /** One-click unsubscribe (RFC 8058), done from the server. Only when the sender supports it. Remembered per sender. */
  app.post("/messages/:id{[0-9]+}/unsubscribe", async (c) => {
    const r = db.prepare("SELECT from_addr, list_unsubscribe, list_unsubscribe_post FROM messages WHERE id = ?").get(Number(c.req.param("id"))) as
      | { from_addr: string | null; list_unsubscribe: string | null; list_unsubscribe_post: string | null }
      | undefined;
    const u = parseUnsubscribe(r?.list_unsubscribe ?? null, r?.list_unsubscribe_post ?? null);
    if (!u?.oneClick || !u.https) return c.json({ error: "this sender doesn't support one-click unsubscribe" }, 422);
    const result = await oneClickUnsubscribe(u.https);
    if (result.ok) recordUnsub(r!.from_addr, "one-click", "done");
    return c.json({ ...result, unsubscribed: unsubState(r!.from_addr) });
  });

  /** Web-page / email unsubscribes: we can't see the outcome, so record that it was requested. */
  app.post("/messages/:id{[0-9]+}/unsubscribe/requested", async (c) => {
    const method = ((await c.req.json().catch(() => ({}))) as { method?: string }).method === "email" ? "email" : "web";
    const r = db.prepare("SELECT from_addr FROM messages WHERE id = ?").get(Number(c.req.param("id"))) as { from_addr: string | null } | undefined;
    if (!r?.from_addr) return c.json({ error: "not found" }, 404);
    recordUnsub(r.from_addr, method, "requested");
    return c.json({ unsubscribed: unsubState(r.from_addr) });
  });

  /** Remote images: remember senders whose images you chose to load. */
  app.get("/images/allowed", (c) => c.json(images.list()));
  app.post("/images/allowed", async (c) => {
    const site = siteOf(((await c.req.json().catch(() => ({}))) as { site?: string }).site);
    if (!site) return c.json({ error: "site required" }, 400);
    images.allow(site);
    return c.json(images.list());
  });
  app.delete("/images/allowed/:site", (c) => {
    images.remove(c.req.param("site").toLowerCase());
    return c.json(images.list());
  });

  app.post("/messages/:id{[0-9]+}/seen", async (c) => {
    const body = z.object({ seen: z.boolean() }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "invalid", issues: body.error.issues }, 400);
    const id = Number(c.req.param("id"));
    const loc = store.messageLocation(id);
    if (!loc) return c.json({ error: "not found" }, 404);
    await syncFor(loc.account_id).setSeen(id, body.data.seen);
    return c.json({ ok: true });
  });

  app.post("/messages/:id{[0-9]+}/archive", async (c) => {
    const id = Number(c.req.param("id"));
    const loc = store.messageLocation(id);
    if (!loc) return c.json({ error: "not found" }, 404);
    await syncFor(loc.account_id).archive(id);
    return c.json({ ok: true });
  });

  const Ids = z.array(z.number().int().positive()).min(1).max(500);

  /** Archive several messages, each with its own account's archive folder. */
  app.post("/messages/archive", async (c) => {
    const body = z.object({ ids: Ids }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "invalid", issues: body.error.issues }, 400);
    const byAccount = new Map<number, number[]>();
    for (const id of new Set(body.data.ids)) {
      const loc = store.messageLocation(id);
      if (loc) byAccount.set(loc.account_id, [...(byAccount.get(loc.account_id) ?? []), id]);
    }
    let archived = 0;
    const failed: Array<{ accountId: number; count: number; error: string }> = [];
    await Promise.all(
      [...byAccount].map(async ([accountId, ids]) => {
        try {
          archived += await syncFor(accountId).archiveMany(ids);
          console.log(`[account ${accountId}] archived ${ids.length} message(s)`);
        } catch (err) {
          console.log(`[account ${accountId}] archive of ${ids.length} message(s) failed: ${(err as Error).message}`);
          failed.push({ accountId, count: ids.length, error: (err as Error).message });
        }
      }),
    );
    return c.json({ ok: failed.length === 0, archived, failed }, failed.length && !archived ? 502 : 200);
  });

  /** Move several messages (all from one account) to one of that account's folders. */
  app.post("/messages/move", async (c) => {
    const body = z.object({ ids: Ids, folderId: z.number().int().positive() }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "invalid", issues: body.error.issues }, 400);
    const target = store.folderById(body.data.folderId);
    if (!target) return c.json({ error: "folder not found" }, 400);
    if (target.special_use === "\\Drafts") return c.json({ error: "can't move mail into Drafts" }, 400);
    const ids = [...new Set(body.data.ids)];
    if (ids.some((id) => store.messageLocation(id)?.account_id !== target.account_id))
      return c.json({ error: "all messages must belong to the folder's account" }, 400);
    try {
      const moved = await syncFor(target.account_id).move(ids, target.id);
      console.log(`[account ${target.account_id}] moved ${moved} message(s) to ${target.path}`);
      return c.json({ ok: true, moved, folder: target.name });
    } catch (err) {
      console.log(`[account ${target.account_id}] move of ${ids.length} message(s) to ${target.path} failed: ${(err as Error).message}`);
      return c.json({ error: (err as Error).message }, 502);
    }
  });

  /** Move to another folder of the same account (drag and drop). Drafts is off limits: drafts are managed separately. */
  app.post("/messages/:id{[0-9]+}/move", async (c) => {
    const body = z.object({ folderId: z.number().int().positive() }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "invalid", issues: body.error.issues }, 400);
    const id = Number(c.req.param("id"));
    const loc = store.messageLocation(id);
    if (!loc) return c.json({ error: "not found" }, 404);
    const target = store.folderById(body.data.folderId);
    if (!target || target.account_id !== loc.account_id) return c.json({ error: "messages can only move within their own account" }, 400);
    if (target.special_use === "\\Drafts") return c.json({ error: "can't move mail into Drafts" }, 400);
    try {
      await syncFor(loc.account_id).move(id, target.id);
      console.log(`[account ${loc.account_id}] moved message ${id} to ${target.path}`);
    } catch (err) {
      console.log(`[account ${loc.account_id}] move of message ${id} to ${target.path} failed: ${(err as Error).message}`);
      return c.json({ error: (err as Error).message }, 502);
    }
    return c.json({ ok: true, folder: target.name });
  });

  /**
   * Search. scope=local: the hub's cache (instant; every word must match sender, subject or preview).
   * scope=server: the mail servers themselves (Gmail All Mail with Gmail syntax; others Inbox/Archive/Sent).
   */
  app.get("/search", async (c) => {
    const q = z
      .object({
        q: z.string().trim().min(1).max(200),
        scope: z.enum(["local", "server"]).default("local"),
        account: z.coerce.number().int().optional(),
        limit: z.coerce.number().int().min(1).max(100).default(50),
      })
      .safeParse(c.req.query());
    if (!q.success) return c.json({ error: "invalid", issues: q.error.issues }, 400);
    const { q: text, scope, account, limit } = q.data;
    if (scope === "local") {
      const terms = text.split(/\s+/).filter(Boolean).slice(0, 8);
      const like = terms.map(() => "(COALESCE(m.subject,'') || ' ' || COALESCE(m.from_name,'') || ' ' || COALESCE(m.from_addr,'') || ' ' || COALESCE(m.snippet,'') || ' ' || COALESCE(t.summary,'')) LIKE ? ESCAPE '\\'");
      const args = terms.map((t) => `%${t.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`);
      const rows = db
        .prepare(`${LIST_SELECT} WHERE ${like.join(" AND ")} ${account ? "AND m.account_id = ?" : ""} ORDER BY m.date DESC LIMIT ?`)
        .all(...args, ...(account ? [account] : []), limit) as ListRow[];
      return c.json({ scope, items: rows.map(toItem) });
    }
    const ids = account ? [account] : store.accountIds();
    const results = await Promise.allSettled(ids.map((id) => syncFor(id).searchServer({ text, limit })));
    const found = results.flatMap((r) => (r.status === "fulfilled" ? r.value : []));
    const errors = results.flatMap((r, i) => (r.status === "rejected" ? [{ accountId: ids[i], error: (r.reason as Error).message }] : []));
    const rows = found.length
      ? (db.prepare(`${LIST_SELECT} WHERE m.id IN (${found.map(() => "?").join(",")}) ORDER BY m.date DESC, m.id DESC LIMIT ?`).all(...found, limit) as ListRow[])
      : [];
    return c.json({ scope, items: rows.map(toItem), errors });
  });

  app.get("/sync/status", (c) => c.json(sync.status()));

  app.post("/accounts/:id{[0-9]+}/sync", (c) => {
    syncFor(Number(c.req.param("id"))).refresh();
    return c.json({ ok: true }, 202);
  });

  return app;
}

export class HttpError extends Error {
  constructor(
    readonly status: 400 | 404 | 409 | 422 | 503,
    message: string,
  ) {
    super(message);
  }
}
