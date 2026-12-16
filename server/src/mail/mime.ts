// Pure helpers for turning IMAP fetch results into rows. No I/O here.
import { convert } from "html-to-text";

export type Address = { name?: string; address?: string };

export type BodyNode = {
  part?: string;
  type: string;
  disposition?: string | false;
  childNodes?: BodyNode[];
};

/** Find the first inline text/plain and text/html parts (ignores attachments). */
export function findTextParts(root: BodyNode | undefined): { text?: string; html?: string; hasAttachments: boolean } {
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
