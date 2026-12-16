// Pure helpers for turning IMAP fetch results into rows. No I/O here.
import { convert } from "html-to-text";
import libmime from "libmime";

export type Address = { name?: string; address?: string };

export type BodyNode = {
  part?: string;
  type: string;
  disposition?: string | false;
  childNodes?: BodyNode[];
  /** Encoded size in bytes, as the server reports it. */
  size?: number;
  encoding?: string;
  /** Content-ID, for images embedded in the HTML (cid:). */
  id?: string;
  parameters?: Record<string, string>;
  dispositionParameters?: Record<string, string>;
};

export type AttachmentInfo = {
  /** IMAP body part number, used to download just this part. */
  part: string;
  filename: string;
  mime: string;
  /** Approximate decoded size in bytes. */
  size: number;
  contentId: string | null;
  /** An image embedded in the HTML body (shown in the message, not listed as an attachment). */
  inline: boolean;
};

const EXT: Record<string, string> = {
  "application/pdf": "pdf", "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "text/calendar": "ics",
  "text/plain": "txt", "text/html": "html", "text/csv": "csv", "application/zip": "zip", "message/rfc822": "eml",
};

const decodeName = (v: string | undefined) => {
  if (!v) return null;
  try {
    return libmime.decodeWords(v).trim() || null;
  } catch {
    return v.trim() || null;
  }
};

/**
 * Attachments from a message's BODYSTRUCTURE: real attachments plus images embedded in the HTML (inline: true).
 * The text/plain and text/html body parts themselves are not attachments.
 */
export function listAttachments(root: BodyNode | undefined): AttachmentInfo[] {
  if (!root) return [];
  const body = findTextParts(root, { bodyOnly: true });
  const out: AttachmentInfo[] = [];
  const walk = (n: BodyNode) => {
    const type = n.type.toLowerCase();
    if (n.childNodes?.length && type.startsWith("multipart/")) {
      n.childNodes.forEach(walk);
      return;
    }
    const part = n.part ?? "1";
    const name = decodeName(n.dispositionParameters?.filename) ?? decodeName(n.parameters?.name);
    const isAttachment = n.disposition === "attachment";
    if (!isAttachment && (part === body.text || part === body.html)) return;
    if (!isAttachment && !name && (type === "text/plain" || type === "text/html")) return; // an alternative body
    if (type.startsWith("multipart/")) return;
    const contentId = n.id ? n.id.replace(/^<|>$/g, "") : null;
    const inline = !isAttachment && type.startsWith("image/") && (!!contentId || n.disposition === "inline");
    const raw = n.size ?? 0;
    const size = n.encoding?.toLowerCase() === "base64" ? Math.floor((raw * 3) / 4) : raw;
    const ext = EXT[type] ?? type.split("/")[1]?.replace(/[^a-z0-9]/g, "").slice(0, 8) ?? "bin";
    const filename = name ?? (type === "message/rfc822" ? "Forwarded message.eml" : `attachment-${part}.${ext}`);
    out.push({ part, filename, mime: type, size, contentId, inline });
  };
  walk(root);
  return out;
}

/** Find the first inline text/plain and text/html parts (ignores attachments). hasAttachments ignores images embedded in the HTML. */
export function findTextParts(root: BodyNode | undefined, opts: { bodyOnly?: boolean } = {}): { text?: string; html?: string; hasAttachments: boolean } {
  const out: { text?: string; html?: string; hasAttachments: boolean } = { hasAttachments: false };
  const walk = (n: BodyNode) => {
    const type = n.type.toLowerCase();
    if (n.disposition === "attachment") {
      out.hasAttachments = true;
      return;
    }
    if (n.childNodes?.length) {
      n.childNodes.forEach(walk);
      return;
    }
    // A single-part message has no part number; IMAP calls its body part "1".
    const part = n.part ?? "1";
    if (type === "text/plain" && !out.text) out.text = part;
    else if (type === "text/html" && !out.html) out.html = part;
    else if (!type.startsWith("text/") && !type.startsWith("multipart/")) out.hasAttachments = true;
  };
  if (root) walk(root);
  if (!opts.bodyOnly && out.hasAttachments) out.hasAttachments = listAttachments(root).some((a) => !a.inline);
  return out;
}

/** Thread key: Gmail's thread id when present, else the root of References, else own Message-ID. */
export function threadKey(opts: { gmailThreadId?: string; references?: string; inReplyTo?: string; messageId?: string }): string | null {
  if (opts.gmailThreadId) return `gm:${opts.gmailThreadId}`;
  const firstRef = opts.references?.match(/<[^>]+>/)?.[0];
  return firstRef ?? opts.inReplyTo?.match(/<[^>]+>/)?.[0] ?? opts.messageId ?? null;
}

/** Parse a raw header block (as returned by FETCH BODY[HEADER.FIELDS (...)]) into lower-cased keys. */
export function parseHeaderBlock(raw: Buffer | string | undefined): Record<string, string> {
  if (!raw) return {};
  const text = raw.toString("utf8").replace(/\r?\n[ \t]+/g, " "); // unfold
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const i = line.indexOf(":");
    if (i <= 0) continue;
    const key = line.slice(0, i).trim().toLowerCase();
    const val = line.slice(i + 1).trim();
    out[key] = out[key] ? `${out[key]} ${val}` : val;
  }
  return out;
}

export function formatAddresses(list: Address[] | undefined): string | null {
  if (!list?.length) return null;
  return list.map((a) => (a.name ? `${a.name} <${a.address ?? ""}>` : (a.address ?? ""))).join(", ");
}

/** HTML → plain text for previews and triage (not for display). Copes with truncated HTML and entities. */
export function htmlToText(html: string): string {
  // A preview may be cut off inside <style>/<head>; drop any unterminated block so CSS doesn't leak into text.
  const safe = html.replace(/<(style|script|head)\b(?![\s\S]*<\/\1>)[\s\S]*$/i, " ");
  return convert(safe, {
    wordwrap: false,
    selectors: [
      { selector: "a", options: { ignoreHref: true } },
      { selector: "img", format: "skip" },
      { selector: "h1", options: { uppercase: false } },
      { selector: "h2", options: { uppercase: false } },
      { selector: "h3", options: { uppercase: false } },
    ],
  });
}

const DECODE: Record<string, string> = {
  "&nbsp;": " ", "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&rsquo;": "\u2019",
  "&lsquo;": "\u2018", "&rdquo;": "\u201d", "&ldquo;": "\u201c", "&hellip;": "\u2026", "&mdash;": "\u2014", "&ndash;": "\u2013",
};

/** Collapse whitespace, drop quoted replies, cap length. */
export function makeSnippet(text: string, max = 200): string {
  const lines = text.split(/\r?\n/).filter((l) => !l.trimStart().startsWith(">"));
  const flat = lines
    .join(" ")
    .replace(/https?:\/\/\S+/g, " ") // long tracking URLs make useless snippets
    .replace(/<\/?[a-z][^>]*>/gi, " ") // stray tags in "plain" text parts
    .replace(/&(?:nbsp|amp|lt|gt|quot|#39|rsquo|lsquo|rdquo|ldquo|hellip|mdash|ndash);/g, (e) => DECODE[e] ?? " ")
    .replace(/[​-‍­͏ ﻿]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

export function toIso(d: Date | string | undefined | null): string | null {
  if (!d) return null;
  const date = d instanceof Date ? d : new Date(d);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}
