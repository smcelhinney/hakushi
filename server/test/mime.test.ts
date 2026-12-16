import { describe, expect, it } from "vitest";
import { findTextParts, htmlToText, makeSnippet, parseHeaderBlock, threadKey, listAttachments, type BodyNode } from "../src/mail/mime.js";
import { embedInlineImages } from "../src/mail/account-sync.js";
import { toSequenceSet } from "../src/mail/store.js";

describe("findTextParts", () => {
  it("handles single-part messages", () => {
    expect(findTextParts({ type: "text/plain" })).toEqual({ text: "1", hasAttachments: false });
  });
  it("finds text + html in multipart/alternative inside mixed, and spots attachments", () => {
    const tree = {
      type: "multipart/mixed",
      childNodes: [
        { type: "multipart/alternative", part: "1", childNodes: [{ type: "text/plain", part: "1.1" }, { type: "text/html", part: "1.2" }] },
        { type: "application/pdf", part: "2", disposition: "attachment" },
      ],
    };
    expect(findTextParts(tree)).toEqual({ text: "1.1", html: "1.2", hasAttachments: true });
  });
});

describe("threadKey", () => {
  it("prefers server thread id, then References root, then In-Reply-To, then own id", () => {
    expect(threadKey({ gmailThreadId: "123", messageId: "<a>" })).toBe("gm:123");
    expect(threadKey({ references: "<root@x> <mid@x>", inReplyTo: "<mid@x>", messageId: "<me@x>" })).toBe("<root@x>");
    expect(threadKey({ inReplyTo: "<mid@x>", messageId: "<me@x>" })).toBe("<mid@x>");
    expect(threadKey({ messageId: "<me@x>" })).toBe("<me@x>");
    expect(threadKey({})).toBeNull();
  });
});

describe("text helpers", () => {
  it("parses and unfolds headers", () => {
    const h = parseHeaderBlock("List-Unsubscribe: <mailto:u@x>,\r\n <https://x/u>\r\nReferences: <a@x>\r\n\r\n");
    expect(h).toEqual({ "list-unsubscribe": "<mailto:u@x>, <https://x/u>", references: "<a@x>" });
  });
  it("strips html", () => {
    expect(makeSnippet(htmlToText("<style>p{}</style><p>Hello&nbsp;<b>there</b></p><p>Tom &amp; Jerry</p>"))).toBe("Hello there Tom & Jerry");
  });
  it("decodes entities and survives HTML cut off inside <style>", () => {
    expect(makeSnippet(htmlToText("<p>__v1rg1l__&rsquo;s Steam Replay</p>"))).toBe("__v1rg1l__\u2019s Steam Replay");
    expect(makeSnippet(htmlToText("<html><head><style>table { mso-table-lspace: 0pt; } td {"))).toBe("");
    expect(makeSnippet(htmlToText("<style>p{}</style><table><tr><td>Hi there</td></tr></table>"))).toBe("Hi there");
  });
  it("drops URLs and stray tags from plain-text snippets", () => {
    expect(makeSnippet("Pluto.TV </div> https://click.example.com/?q=abc Must-see marathons")).toBe("Pluto.TV Must-see marathons");
  });
  it("drops quoted lines and caps length", () => {
    expect(makeSnippet("Sure!\n> old stuff\n> more")).toBe("Sure!");
    expect(makeSnippet("x".repeat(500)).length).toBe(200);
  });
});

describe("toSequenceSet", () => {
  it("compresses runs", () => {
    expect(toSequenceSet([10, 1, 2, 3, 7, 9, 3])).toBe("1:3,7,9:10");
    expect(toSequenceSet([])).toBe("");
  });
});

describe("attachments", () => {
  // multipart/mixed( multipart/related( multipart/alternative(text, html), inline logo ), pdf, html file, forwarded mail )
  const tree: BodyNode = {
    type: "multipart/mixed",
    childNodes: [
      {
        part: "1", type: "multipart/related",
        childNodes: [
          { part: "1.1", type: "multipart/alternative", childNodes: [{ part: "1.1.1", type: "text/plain" }, { part: "1.1.2", type: "text/html" }] },
          { part: "1.2", type: "image/png", id: "<logo@x>", disposition: "inline", encoding: "base64", size: 400, parameters: { name: "logo.png" } },
        ],
      },
      { part: "2", type: "application/pdf", disposition: "attachment", encoding: "base64", size: 4000, dispositionParameters: { filename: "=?UTF-8?Q?Rechnung_M=C3=A4rz.pdf?=" } },
      { part: "3", type: "text/html", disposition: "attachment", size: 120, dispositionParameters: { filename: "page.html" } },
      { part: "4", type: "message/rfc822", size: 900 },
    ],
  };

  it("lists real attachments and marks embedded images inline", () => {
    const list = listAttachments(tree);
    expect(list.map((a) => [a.part, a.filename, a.inline])).toEqual([
      ["1.2", "logo.png", true],
      ["2", "Rechnung März.pdf", false],
      ["3", "page.html", false],
      ["4", "Forwarded message.eml", false],
    ]);
    expect(list[1]!.size).toBe(3000); // base64 size → decoded estimate
    expect(list[0]!.contentId).toBe("logo@x");
  });

  it("doesn't count an embedded logo as an attachment", () => {
    const newsletter: BodyNode = {
      type: "multipart/related",
      childNodes: [{ part: "1", type: "text/html" }, { part: "2", type: "image/png", id: "<logo@x>", disposition: "inline" }],
    };
    expect(findTextParts(newsletter).hasAttachments).toBe(false);
    expect(findTextParts(tree).hasAttachments).toBe(true);
  });

  it("embeds cid images as data: URIs, skipping SVG and missing references", () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    const html = '<img src="cid:logo@x"><img src="CID:logo@x"><img src="cid:other">';
    const out = embedInlineImages(html, [
      { cid: "<logo@x>", contentType: "image/png", content: png },
      { cid: "other", contentType: "image/svg+xml", content: Buffer.from("<svg/>") },
    ]);
    expect(out).toBe(`<img src="data:image/png;base64,${png.toString("base64")}"><img src="data:image/png;base64,${png.toString("base64")}"><img src="cid:other">`);
  });
});
