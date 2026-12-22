import { randomBytes } from "node:crypto";
import { createTransport } from "nodemailer";
import { appPasswordHint } from "../imap/presets.js";
import MailComposer from "nodemailer/lib/mail-composer";
import addressparser from "nodemailer/lib/addressparser";

export type SmtpCreds = { host: string; port: number; secure: boolean; username: string; password: string };
export type Address = { name: string; address: string };

/** Parse "Name <a@b.c>, d@e.f" lists. Throws on anything that isn't an email address. */
export function parseAddresses(list: string[] | undefined): Address[] {
  const out: Address[] = [];
  for (const item of list ?? []) {
    for (const a of addressparser(item, { flatten: true }) as Array<{ name: string; address?: string }>) {
      if (!a.address || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(a.address)) throw new Error(`Not an email address: ${a.name || item}`);
      out.push({ name: a.name ?? "", address: a.address });
    }
  }
  return out;
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** Plain text → simple HTML: paragraphs, links, and "> " quoted blocks as <blockquote>. */
export function textToHtml(text: string): string {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  let quote: string[] = [];
  const flush = () => {
    if (quote.length) out.push(`<blockquote style="margin:0 0 0 .8ex;border-left:2px solid #ccc;padding-left:1ex;color:#555">${quote.join("<br>")}</blockquote>`);
    quote = [];
  };
  for (const l of lines) {
    const linked = (s: string) => esc(s).replace(/\bhttps?:\/\/[^\s<]+/g, (u) => `<a href="${u}">${u}</a>`);
    if (/^>\s?/.test(l)) quote.push(linked(l.replace(/^>\s?/, "")));
    else {
      flush();
      out.push(linked(l));
    }
  }
  flush();
  return `<div style="font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;font-size:14px;line-height:1.5">${out.join("<br>").replace(/(<br>){3,}/g, "<br><br>")}</div>`;
}

export type Outgoing = {
  from: Address;
  to: Address[];
  cc: Address[];
  bcc: Address[];
  subject: string;
  text: string;
  inReplyTo?: string | null;
  references?: string[];
  /** A calendar invitation (iCalendar with METHOD:REQUEST) that mail apps show with Accept / Decline. */
  invite?: string;
};

/**
 * Build the raw message. Bcc stays out of the headers (it's only in the SMTP envelope), except for drafts,
 * which keep it so the draft reopens with its Bcc. `sentCopy` is the same message with its Bcc header, for the
 * Sent folder, so you can still see whom you Bcc'd (as other mail clients do); it's never delivered.
 */
export async function buildMessage(o: Outgoing, opts: { draft?: boolean } = {}): Promise<{ raw: Buffer; sentCopy: Buffer; messageId: string }> {
  const domain = o.from.address.split("@")[1] ?? "localhost";
  const messageId = `<${Date.now().toString(36)}.${randomBytes(8).toString("hex")}@${domain}>`;
  const mail = new MailComposer({
    from: o.from,
    to: o.to,
    cc: o.cc.length ? o.cc : undefined,
    bcc: o.bcc.length ? o.bcc : undefined,
    subject: o.subject,
    text: o.text,
    html: textToHtml(o.text),
    messageId,
    inReplyTo: o.inReplyTo ?? undefined,
    references: o.references?.length ? o.references : undefined,
    icalEvent: o.invite ? { method: "REQUEST", filename: "invite.ics", content: o.invite } : undefined,
    date: new Date(),
    xMailer: false,
  });
  const node = mail.compile();
  const build = (keepBcc: boolean) => {
    node.keepBcc = keepBcc;
    return new Promise<Buffer>((resolve, reject) => node.build((err, buf) => (err ? reject(err) : resolve(buf))));
  };
  const raw = await build(!!opts.draft);
  const sentCopy = opts.draft || !o.bcc.length ? raw : await build(true);
  return { raw, sentCopy, messageId };
}

function transport(c: SmtpCreds) {
  return createTransport({
    host: c.host,
    port: c.port,
    secure: c.secure,
    auth: { user: c.username, pass: c.password },
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
  });
}

export async function smtpVerify(c: SmtpCreds): Promise<{ ok: true } | { ok: false; error: string }> {
  const t = transport(c);
  try {
    await t.verify();
    return { ok: true };
  } catch (err) {
    return { ok: false, error: describeSmtpError(err, c.host) };
  } finally {
    t.close();
  }
}

export async function smtpSend(c: SmtpCreds, o: Outgoing, raw: Buffer) {
  const t = transport(c);
  try {
    const info = await t.sendMail({
      envelope: { from: o.from.address, to: [...o.to, ...o.cc, ...o.bcc].map((a) => a.address) },
      raw,
    });
    return { accepted: info.accepted.map(String), rejected: info.rejected.map(String) };
  } finally {
    t.close();
  }
}

export function describeSmtpError(err: unknown, host: string): string {
  const e = err as { code?: string; responseCode?: number; message?: string };
  if (e?.code === "EAUTH" || e?.responseCode === 535) {
    const hint = appPasswordHint(host);
    return hint ? `Sending failed: the server rejected the login. ${hint}` : "Sending failed: the mail server rejected the login.";
  }
  if (e?.code === "ECONNECTION" || e?.code === "ETIMEDOUT" || e?.code === "ESOCKET") return `Couldn't reach the outgoing mail server (${host}).`;
  if (e?.responseCode && e.responseCode >= 500) return `The mail server refused the message: ${e.message}`;
  return e?.message ?? "Sending failed";
}
