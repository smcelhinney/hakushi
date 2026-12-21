import { Hono } from "hono";
import { z } from "zod";
import type { DB } from "../db.js";
import type { Vault } from "../crypto.js";
import type { SyncControl } from "../mail/sync-manager.js";
import type { MailStore } from "../mail/store.js";
import { buildMessage, describeSmtpError, parseAddresses, smtpSend, smtpVerify, type Address, type SmtpCreds } from "../mail/send.js";
import { HttpError } from "./mail.js";
import { smtpSavesSent } from "../imap/presets.js";
import type { DraftService } from "../mail/drafts.js";

type AccountRow = {
  id: number; name: string; email: string; username: string; password_enc: string;
  smtp_host: string | null; smtp_port: number | null; smtp_secure: number; from_name: string | null;
};

const Send = z.object({
  accountId: z.number().int(),
  to: z.array(z.string()).default([]),
  cc: z.array(z.string()).default([]),
  bcc: z.array(z.string()).default([]),
  subject: z.string().max(998).default(""),
  text: z.string().max(500_000),
  replyTo: z.object({ messageId: z.number().int(), mode: z.enum(["reply", "replyAll", "forward"]) }).optional(),
  draftId: z.number().int().optional(), // sending a saved draft: it's removed from Drafts afterwards
  inReplyTo: z.string().max(998).nullable().optional(), // threading carried over from a reopened draft
  references: z.array(z.string().max(998)).max(50).optional(),
});

const reSubject = (s: string, prefix: "Re" | "Fwd") => (new RegExp(`^${prefix}:`, "i").test(s.trim()) ? s.trim() : `${prefix}: ${s.trim()}`);
const fmt = (a: Address) => (a.name ? `${a.name} <${a.address}>` : a.address);
const safeParse = (s: string | null) => {
  try {
    return parseAddresses(s ? [s] : []);
  } catch {
    return [];
  }
};

export function composeRoutes(deps: { db: DB; vault: Vault; store: MailStore; sync: SyncControl; drafts: DraftService }) {
  const { db, vault, store, sync, drafts } = deps;
  const app = new Hono();

  const account = (id: number) => {
    const a = db.prepare("SELECT id, name, email, username, password_enc, smtp_host, smtp_port, smtp_secure, from_name FROM accounts WHERE id = ?").get(id) as AccountRow | undefined;
    if (!a) throw new HttpError(404, "account not found");
    if (!a.smtp_host) throw new HttpError(422, "Set the outgoing (SMTP) server for this account in Settings → Accounts.");
    return a;
  };
  const creds = (a: AccountRow): SmtpCreds => ({ host: a.smtp_host!, port: a.smtp_port ?? 465, secure: a.smtp_secure === 1, username: a.username, password: vault.decrypt(a.password_enc) });
  const ownAddresses = () => new Set((db.prepare("SELECT lower(email) e FROM accounts").all() as { e: string }[]).map((r) => r.e));

  /** Prefilled reply / reply-all / forward: recipients, subject and the quoted original. */
  app.get("/messages/:id{[0-9]+}/draft", async (c) => {
    const id = Number(c.req.param("id"));
    const mode = z.enum(["reply", "replyAll", "forward"]).parse(c.req.query("mode") ?? "reply");
    const loc = store.messageLocation(id);
    if (!loc) return c.json({ error: "not found" }, 404);
    if (!loc.body_fetched) {
      const s = sync.get(loc.account_id);
      if (!s) throw new HttpError(503, "account is not syncing");
      await s.fetchBody(id);
    }
    const m = db
      .prepare("SELECT account_id, from_name, from_addr, to_addrs, cc_addrs, reply_to, subject, date, body_text FROM messages WHERE id = ?")
      .get(id) as { account_id: number; from_name: string | null; from_addr: string | null; to_addrs: string | null; cc_addrs: string | null; reply_to: string | null; subject: string | null; date: string | null; body_text: string | null };
    const own = ownAddresses();
    const me = ((db.prepare("SELECT lower(email) e FROM accounts WHERE id = ?").get(m.account_id) as { e: string } | undefined)?.e ?? "").toLowerCase();
    const sender: Address = { name: m.from_name ?? "", address: m.from_addr ?? "" };
    const replyTarget = safeParse(m.reply_to)[0] ?? sender;
    // The address you're replying from is never a recipient. Your *other* accounts can be: mail from your
    // Gmail to your Spacemail address replies back to the Gmail address. Cc never copies any of your own addresses.
    const notMe = (a: Address) => a.address.toLowerCase() !== me;
    const notOwn = (a: Address) => !own.has(a.address.toLowerCase());
    const when = m.date ? new Date(m.date).toUTCString().replace(/:\d\d GMT$/, " GMT") : "";
    const body = (m.body_text ?? "").replace(/\r\n/g, "\n").trimEnd();
    let to: Address[] = [];
    let cc: Address[] = [];
    let text: string;
    let subject: string;
    if (mode === "forward") {
      subject = reSubject(m.subject ?? "", "Fwd");
      text = `\n\n---------- Forwarded message ---------\nFrom: ${fmt(sender)}\nDate: ${when}\nSubject: ${m.subject ?? ""}\nTo: ${m.to_addrs ?? ""}\n${m.cc_addrs ? `Cc: ${m.cc_addrs}\n` : ""}\n${body}\n`;
    } else {
      subject = reSubject(m.subject ?? "", "Re");
      // Replying to your own sent mail goes back to its original recipients.
      to = notMe(replyTarget) ? [replyTarget] : safeParse(m.to_addrs).filter(notMe).slice(0, 1);
      if (mode === "replyAll") {
        const seen = new Set(to.map((a) => a.address.toLowerCase()));
        cc = [...safeParse(m.to_addrs), ...safeParse(m.cc_addrs)].filter((a) => notOwn(a) && !seen.has(a.address.toLowerCase()) && seen.add(a.address.toLowerCase()));
      }
      text = `\n\nOn ${when}, ${fmt(sender)} wrote:\n${body.split("\n").map((l) => `> ${l}`).join("\n")}\n`;
    }
    return c.json({ accountId: m.account_id, to: to.map(fmt), cc: cc.map(fmt), subject, text, replyTo: { messageId: id, mode } });
  });

  /** Recipient suggestions from people in your mail. */
  app.get("/contacts", (c) => {
    const q = (c.req.query("q") ?? "").trim().toLowerCase();
    if (q.length < 2) return c.json([]);
    const like = `%${q.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
    const rows = db
      .prepare(
        `SELECT from_name AS name, lower(from_addr) AS address, count(*) n, max(date) last FROM messages
         WHERE from_addr IS NOT NULL AND (lower(from_addr) LIKE ? ESCAPE '\\' OR lower(COALESCE(from_name,'')) LIKE ? ESCAPE '\\')
           AND COALESCE(list_unsubscribe, '') = '' AND lower(from_addr) NOT LIKE '%noreply%' AND lower(from_addr) NOT LIKE '%no-reply%'
         GROUP BY lower(from_addr) ORDER BY n DESC, last DESC LIMIT 8`,
      )
      .all(like, like) as Array<{ name: string | null; address: string }>;
    return c.json(rows.map((r) => ({ name: r.name, address: r.address, label: r.name ? `${r.name} <${r.address}>` : r.address })));
  });

  /** Send. Saves a copy to Sent (Gmail does that itself) and flags the original when replying/forwarding. */
  app.post("/send", async (c) => {
    const body = Send.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "invalid", issues: body.error.issues }, 400);
    const b = body.data;
    const a = account(b.accountId);
    let to: Address[], cc: Address[], bcc: Address[];
    try {
      [to, cc, bcc] = [parseAddresses(b.to), parseAddresses(b.cc), parseAddresses(b.bcc)];
    } catch (err) {
      return c.json({ error: (err as Error).message }, 400);
    }
    if (!to.length && !cc.length && !bcc.length) return c.json({ error: "Add at least one recipient." }, 400);

    let inReplyTo: string | null = b.inReplyTo ?? null;
    let references: string[] = b.references ?? [];
    if (b.replyTo) {
      const orig = db.prepare("SELECT message_id, references_hdr FROM messages WHERE id = ?").get(b.replyTo.messageId) as
        | { message_id: string | null; references_hdr: string | null }
        | undefined;
      if (orig?.message_id) {
        inReplyTo = orig.message_id;
        references = [...(orig.references_hdr?.match(/<[^>]+>/g) ?? []), orig.message_id].slice(-20);
      }
    }
    const out = { from: { name: a.from_name ?? "", address: a.email }, to, cc, bcc, subject: b.subject, text: b.text, inReplyTo, references };
    const { raw, sentCopy, messageId } = await buildMessage(out);
    let result;
    try {
      result = await smtpSend(creds(a), out, raw);
    } catch (err) {
      return c.json({ error: describeSmtpError(err, a.smtp_host!) }, 502);
    }
    // Remember the Bcc: Gmail's own Sent copy never has it, and it's only in the envelope otherwise.
    if (bcc.length) {
      db.prepare("INSERT OR REPLACE INTO sent_bcc (account_id, message_id, bcc) VALUES (?, ?, ?)").run(a.id, messageId, bcc.map(fmt).join(", "));
    }
    const s = sync.get(a.id);
    let savedToSent = smtpSavesSent(a.smtp_host!); // Gmail, Yahoo and AOL file sent mail themselves
    if (!savedToSent && s) {
      savedToSent = await s.appendToSent(sentCopy).then(() => true, () => false);
    }
    if (b.replyTo && s) void s.markReplied(b.replyTo.messageId, b.replyTo.mode === "forward" ? "forwarded" : "answered");
    else if (inReplyTo && s) {
      // A reopened reply draft: find the original by Message-ID to flag it answered.
      const orig = db.prepare("SELECT id FROM messages WHERE account_id = ? AND message_id = ? ORDER BY id LIMIT 1").get(a.id, inReplyTo) as { id: number } | undefined;
      if (orig) void s.markReplied(orig.id, "answered");
    }
    if (b.draftId) drafts.remove(b.draftId); // instant locally; the server copy goes in the background
    s?.refresh();
    return c.json({ ok: true, messageId, accepted: result.accepted, rejected: result.rejected, savedToSent });
  });

  // ---------- drafts (stored in each account's Drafts folder on the server) ----------
  const DraftBody = z.object({
    accountId: z.number().int(),
    to: z.array(z.string()).default([]),
    cc: z.array(z.string()).default([]),
    bcc: z.array(z.string()).default([]),
    subject: z.string().max(998).default(""),
    text: z.string().max(500_000).default(""),
    replyTo: z.object({ messageId: z.number().int(), mode: z.enum(["reply", "replyAll", "forward"]) }).optional(),
    inReplyTo: z.string().max(998).nullable().optional(),
    references: z.array(z.string().max(998)).max(50).optional(),
    draftId: z.number().int().optional(),
  });

  /** All drafts (local-first; drafts made in other apps are imported). */
  app.get("/drafts", async (c) => {
    // Always answer from the local table; drafts made in other apps are picked up in the background (SSE announces them).
    if (c.req.query("refresh") !== "0") void drafts.reconcile();
    const rows = await drafts.list({ refresh: false });
    return c.json({
      items: rows.map((r) => {
        const to = (JSON.parse(r.to_json) as string[]).join(", ");
        return {
          id: r.id, accountId: r.account_id, accountName: r.account_name, accountColour: r.account_colour, folderId: -1, threadId: null,
          from: { name: to ? `To: ${to}` : "(no recipients)", address: null }, to, subject: r.subject, date: `${r.updated_at.replace(" ", "T")}Z`,
          snippet: r.body ? r.body.replace(/\s+/g, " ").slice(0, 200) : null, seen: true, flagged: false, hasAttachments: false, isList: false, triage: null,
          draftStatus: r.sync_status, draftError: r.sync_error,
        };
      }),
    });
  });

  app.get("/drafts/:id{[0-9]+}", async (c) => {
    try {
      return c.json(await drafts.open(Number(c.req.param("id"))));
    } catch (err) {
      return c.json({ error: (err as Error).message }, 404);
    }
  });

  app.post("/drafts", async (c) => {
    const body = DraftBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "invalid", issues: body.error.issues }, 400);
    const b = body.data;
    try {
      const draftId = drafts.save(
        { accountId: b.accountId, to: b.to, cc: b.cc, bcc: b.bcc, subject: b.subject, text: b.text, replyToMessageId: b.replyTo?.messageId, inReplyTo: b.inReplyTo, references: b.references },
        b.draftId,
      );
      return c.json({ draftId }, 201);
    } catch (err) {
      return c.json({ error: (err as Error).message }, 400);
    }
  });

  app.delete("/drafts/:id{[0-9]+}", (c) => {
    drafts.remove(Number(c.req.param("id")));
    return c.json({ ok: true });
  });

  /** Check the outgoing server login without sending anything. */
  app.post("/accounts/:id{[0-9]+}/smtp-test", async (c) => {
    const a = account(Number(c.req.param("id")));
    return c.json(await smtpVerify(creds(a)));
  });

  return app;
}
