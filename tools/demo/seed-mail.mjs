// Demo data: fictional mail for two accounts on a throwaway Dovecot (see tools/demo/run.sh).
// Everything here is made up: people, companies and domains are invented (each domain checked to have no DNS records).
import { createRequire } from "node:module";
const { ImapFlow } = createRequire("/app/package.json")("imapflow");
import zlib from "node:zlib";

/** A small generated "landscape" PNG (sky, hills, ground) so attachment thumbnails look like photos. */
function landscape(w, h, [sky1, sky2, hill, ground]) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
  const rows = [];
  for (let y = 0; y < h; y++) {
    const row = [0];
    for (let x = 0; x < w; x++) {
      const hillY = h * 0.55 + Math.sin(x / w * 5.5) * h * 0.08;
      const c = y > h * 0.8 ? ground : y > hillY ? hill : mix(sky1, sky2, y / (h * 0.6));
      row.push(...c);
    }
    rows.push(Buffer.from(row));
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(Buffer.concat(rows))), chunk("IEND", Buffer.alloc(0))]);
}
const pdf = (title) => Buffer.from(`%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj 4 0 obj<</Length 60>>stream\nBT /F1 24 Tf 72 760 Td (${title}) Tj ET\nendstream endobj 5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n`);
const HOST = process.env.IMAP_HOST ?? "ui-demo-dovecot";

const ago = (days, h, m = 0) => {
  const d = new Date();
  d.setDate(d.getDate() - days);
  d.setHours(h, m, 0, 0);
  return d;
};

const html = (title, paras) =>
  `<!doctype html><html><body style="font-family:Georgia,serif;max-width:600px;margin:auto;color:#222">` +
  `<h1 style="font-family:Helvetica,Arial,sans-serif">${title}</h1>${paras.map((p) => `<p style="font-size:16px;line-height:1.6">${p}</p>`).join("")}` +
  `<p style="font-size:12px;color:#888">You're receiving this because you subscribed. <a href="https://weeklybyte.news/unsubscribe">Unsubscribe</a></p></body></html>`;

function mime({ from, to, subject, date, text, htmlBody, list, id, files }) {
  const headers = [`From: ${from}`, `To: ${to}`, `Subject: ${subject}`, `Date: ${date.toUTCString()}`, `Message-ID: <${id}@fernbrook.me>`, "MIME-Version: 1.0"];
  if (list) headers.push(`List-Unsubscribe: <https://${list}/unsubscribe?u=demo>, <mailto:unsubscribe@${list}>`, "List-Unsubscribe-Post: List-Unsubscribe=One-Click", `List-Id: <news.${list}>`);
  if (files?.length) {
    const b = "demo-mixed";
    headers.push(`Content-Type: multipart/mixed; boundary="${b}"`);
    const parts = [`--${b}`, "Content-Type: text/plain; charset=utf-8", "", text];
    for (const f of files) parts.push(`--${b}`, `Content-Type: ${f.type}; name="${f.name}"`, `Content-Disposition: attachment; filename="${f.name}"`, "Content-Transfer-Encoding: base64", "", f.data.toString("base64").replace(/.{76}/g, "$&\r\n"));
    return [...headers, "", ...parts, `--${b}--`, ""].join("\r\n");
  }
  if (htmlBody) {
    const b = "demo-boundary";
    headers.push(`Content-Type: multipart/alternative; boundary="${b}"`);
    return [...headers, "", `--${b}`, "Content-Type: text/plain; charset=utf-8", "", text, `--${b}`, "Content-Type: text/html; charset=utf-8", "", htmlBody, `--${b}--`, ""].join("\r\n");
  }
  return [...headers, "Content-Type: text/plain; charset=utf-8", "", text].join("\r\n");
}

const PERSONAL = "Alex Morgan <alex@fernbrook.me>";
const WORK = "Alex Morgan <alex@larchworks.io>";

const accounts = {
  alex: {
    folders: ["Receipts", "Travel"],
    inbox: [
      { from: "Jamie Rivera <jamie@quillnote.me>", subject: "Dinner on Saturday?", date: ago(0, 9, 12), text: "Hey Alex,\n\nAre you free for dinner on Saturday? We were thinking 7pm at that new Lebanese place on Harbour Street. Let me know and I'll book a table for four.\n\nJamie" },
      { from: "Skylark Air <bookings@skylarkair.travel>", subject: "Your flight to Lisbon is confirmed", date: ago(0, 8, 40), text: "Booking reference: QX7P2L\n\nFlight SK 482, Dublin to Lisbon\nFriday 18 December, departs 08:15, arrives 11:05\n\nOnline check-in opens 24 hours before departure.\n\nHave a great trip!" },
      { from: "The Weekly Byte <hello@weeklybyte.news>", subject: "Issue #142: The quiet rise of local-first software", date: ago(0, 7, 0), list: "weeklybyte.news",
        text: "This week: why local-first apps feel so fast, a tour of CRDTs, and five tools worth trying.",
        htmlBody: html("The quiet rise of local-first software", ["Apps that keep your data on your own device first, and sync in the background, feel instant. This week we look at why, and at the tools that make it practical.", "<b>Also inside:</b> a gentle introduction to CRDTs, a reader's home-server setup, and five small tools worth trying this weekend."]) },
      { from: "Prize Centre <winner@claim-prizes-now.biz>", subject: "Congratulations Alex! You've been selected for a $500 gift card", date: ago(0, 6, 3), text: "You have been selected! Click the link below within 24 hours to claim your $500 gift card. Only a small processing fee is required." },
      { from: "Riverside Dental <reminders@riversidedental.clinic>", subject: "Appointment reminder: Tuesday 22 December, 10:30", date: ago(1, 16, 20), text: "Hi Alex,\n\nThis is a reminder of your check-up with Dr. Okafor on Tuesday 22 December at 10:30.\n\nReply C to confirm or call us to reschedule." },
      { from: "Sam Patel <sam@tallowpost.me>", subject: "Photos from the hike", date: ago(1, 13, 5), text: "Finally got around to sorting the photos from Sunday. The one at the summit came out brilliantly! The rest are in the shared album.\n\nSam", seen: true,
        files: [
          { name: "summit.png", type: "image/png", data: landscape(480, 320, [[118, 166, 214], [214, 228, 240], [86, 120, 92], [64, 92, 70]]) },
          { name: "lake-at-dusk.png", type: "image/png", data: landscape(480, 320, [[244, 160, 110], [250, 214, 170], [70, 84, 110], [44, 58, 84]]) },
        ] },
      { from: "Harbour Bank <no-reply@harbourbank.money>", subject: "Your December statement is ready", date: ago(1, 9, 30), text: "Your statement for December is now available in online banking.", seen: true },
      { from: "Greenleaf Market <orders@greenleafgrocer.shop>", subject: "Order #48213 has shipped", date: ago(2, 18, 45), text: "Good news! Your order is on its way and should arrive on Thursday.\n\nTrack your parcel in your account.", seen: true },
      { from: "Trailhead Outfitters <deals@trailheadoutfit.co>", subject: "Winter sale: 30% off jackets this week", date: ago(2, 11, 0), list: "trailheadoutfit.co",
        text: "Our winter sale is on: 30% off all jackets until Sunday.", htmlBody: html("Winter sale", ["30% off all jackets until Sunday. Free returns, as always."]) },
    ],
    other: { Receipts: [{ from: "Greenleaf Market <orders@greenleafgrocer.shop>", subject: "Receipt for order #48213", date: ago(3, 18, 40), text: "Thanks for your order. Total: €42.80", seen: true }] },
  },
  work: {
    folders: ["Projects", "Clients"],
    inbox: [
      { from: "Priya Shah <priya.shah@larchworks.io>", subject: "Q1 roadmap review: comments by Thursday?", date: ago(0, 10, 2), text: "Hi Alex,\n\nI've shared the Q1 roadmap draft. Could you add your comments on the onboarding and billing sections by Thursday? We'll finalise it in Friday's planning meeting.\n\nThanks,\nPriya" },
      { from: "Tom Becker <tom@ostranderstudio.com>", subject: "Re: Website copy for the launch", date: ago(0, 9, 47), text: "Thanks Alex, the new homepage copy reads really well. Two small tweaks on the pricing page and we're good to go. I'll send them over this afternoon.\n\nTom" },
      { from: "Ostrander Studio <billing@ostranderstudio.com>", subject: "Invoice INV-2049 for December", date: ago(0, 8, 15), text: "Please find invoice INV-2049 for December attached. Amount due: €3,200. Due date: 31 December.",
        files: [{ name: "INV-2049.pdf", type: "application/pdf", data: pdf("Ostrander Studio - Invoice INV-2049") }] },
      { from: "Mailbox Admin <admin@mailbox-quota-alert.top>", subject: "URGENT: Verify your mailbox storage now", date: ago(0, 5, 50), text: "Your mailbox is almost full and will be suspended. Verify your account immediately to avoid losing messages." },
      { from: "Ticketlane <notifications@ticketlane.dev>", subject: "3 issues were assigned to you", date: ago(1, 17, 30), text: "NW-318 Billing page shows wrong currency\nNW-322 Export CSV times out\nNW-325 Update onboarding copy" },
      { from: "Summit Events <tickets@summitevents.io>", subject: "Your ticket: Product Summit, 14 January", date: ago(1, 12, 0), text: "Your ticket for Product Summit on 14 January is attached. Doors open at 09:00." },
      { from: "Lena Fischer <lena.fischer@larchworks.io>", subject: "Lunch tomorrow?", date: ago(2, 12, 10), text: "Fancy grabbing lunch tomorrow? I want to pick your brain about the analytics dashboard.", seen: true },
    ],
    other: { Projects: [{ from: "Priya Shah <priya.shah@larchworks.io>", subject: "Kick-off notes", date: ago(6, 15, 0), text: "Notes from the kick-off are in the shared folder.", seen: true }] },
  },
};

for (const [user, a] of Object.entries(accounts)) {
  const to = user === "alex" ? PERSONAL : WORK;
  const c = new ImapFlow({ host: HOST, port: 31143, secure: false, tls: { rejectUnauthorized: false }, auth: { user, pass: "pass" }, logger: false });
  await c.connect();
  for (const f of a.folders) await c.mailboxCreate(f).catch(() => {});
  let n = 0;
  const put = async (box, m) => c.append(box, mime({ ...m, to, id: `${user}-${++n}` }), m.seen ? ["\\Seen"] : [], m.date);
  for (const m of a.inbox) await put("INBOX", m);
  for (const [box, ms] of Object.entries(a.other)) for (const m of ms) await put(box, m);
  await c.append("Sent", mime({ from: to, to: "Jamie Rivera <jamie@quillnote.me>", subject: "Re: Book club", date: ago(3, 20, 0), text: "Count me in!", id: `${user}-sent` }), ["\\Seen"]);
  await c.logout();
}
console.log("mail seeded");
