// Demo data: fictional mail for two accounts on a throwaway Dovecot (see tools/demo/run.sh).
// Everything here is made up: people, companies and domains use reserved example names.
import { createRequire } from "node:module";
const { ImapFlow } = createRequire("/app/package.json")("imapflow");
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
  `<p style="font-size:12px;color:#888">You're receiving this because you subscribed. <a href="https://example.com/unsubscribe">Unsubscribe</a></p></body></html>`;

function mime({ from, to, subject, date, text, htmlBody, list, id }) {
  const headers = [`From: ${from}`, `To: ${to}`, `Subject: ${subject}`, `Date: ${date.toUTCString()}`, `Message-ID: <${id}@demo.example>`, "MIME-Version: 1.0"];
  if (list) headers.push(`List-Unsubscribe: <https://${list}/unsubscribe?u=demo>, <mailto:unsubscribe@${list}>`, "List-Unsubscribe-Post: List-Unsubscribe=One-Click", `List-Id: <news.${list}>`);
  if (htmlBody) {
    const b = "demo-boundary";
    headers.push(`Content-Type: multipart/alternative; boundary="${b}"`);
    return [...headers, "", `--${b}`, "Content-Type: text/plain; charset=utf-8", "", text, `--${b}`, "Content-Type: text/html; charset=utf-8", "", htmlBody, `--${b}--`, ""].join("\r\n");
  }
  return [...headers, "Content-Type: text/plain; charset=utf-8", "", text].join("\r\n");
}

const PERSONAL = "Alex Morgan <alex@example.com>";
const WORK = "Alex Morgan <alex@northwind.example>";

const accounts = {
  alex: {
    folders: ["Receipts", "Travel"],
    inbox: [
      { from: "Jamie Rivera <jamie.rivera@example.net>", subject: "Dinner on Saturday?", date: ago(0, 9, 12), text: "Hey Alex,\n\nAre you free for dinner on Saturday? We were thinking 7pm at that new Lebanese place on Harbour Street. Let me know and I'll book a table for four.\n\nJamie" },
      { from: "Northwind Air <bookings@northwind-air.example>", subject: "Your flight to Lisbon is confirmed", date: ago(0, 8, 40), text: "Booking reference: QX7P2L\n\nFlight NW 482, Dublin to Lisbon\nFriday 18 December, departs 08:15, arrives 11:05\n\nOnline check-in opens 24 hours before departure.\n\nHave a great trip!" },
      { from: "The Weekly Byte <hello@weeklybyte.example>", subject: "Issue #142: The quiet rise of local-first software", date: ago(0, 7, 0), list: "weeklybyte.example",
        text: "This week: why local-first apps feel so fast, a tour of CRDTs, and five tools worth trying.",
        htmlBody: html("The quiet rise of local-first software", ["Apps that keep your data on your own device first, and sync in the background, feel instant. This week we look at why, and at the tools that make it practical.", "<b>Also inside:</b> a gentle introduction to CRDTs, a reader's home-server setup, and five small tools worth trying this weekend."]) },
      { from: "Prize Centre <winner@claim-now.example>", subject: "Congratulations Alex! You've been selected for a $500 gift card", date: ago(0, 6, 3), text: "You have been selected! Click the link below within 24 hours to claim your $500 gift card. Only a small processing fee is required." },
      { from: "Riverside Dental <reminders@riverside-dental.example>", subject: "Appointment reminder: Tuesday 22 December, 10:30", date: ago(1, 16, 20), text: "Hi Alex,\n\nThis is a reminder of your check-up with Dr. Okafor on Tuesday 22 December at 10:30.\n\nReply C to confirm or call us to reschedule." },
      { from: "Sam Patel <sam.patel@example.org>", subject: "Photos from the hike", date: ago(1, 13, 5), text: "Finally got around to sorting the photos from Sunday. The one at the summit came out brilliantly! Shared album link to follow.\n\nSam", seen: true },
      { from: "Harbour Bank <no-reply@harbourbank.example>", subject: "Your December statement is ready", date: ago(1, 9, 30), text: "Your statement for December is now available in online banking.", seen: true },
      { from: "Greenleaf Market <orders@greenleaf.example>", subject: "Order #48213 has shipped", date: ago(2, 18, 45), text: "Good news! Your order is on its way and should arrive on Thursday.\n\nTrack your parcel in your account.", seen: true },
      { from: "Trailhead Outfitters <deals@trailhead.example>", subject: "Winter sale: 30% off jackets this week", date: ago(2, 11, 0), list: "trailhead.example",
        text: "Our winter sale is on: 30% off all jackets until Sunday.", htmlBody: html("Winter sale", ["30% off all jackets until Sunday. Free returns, as always."]) },
    ],
    other: { Receipts: [{ from: "Greenleaf Market <orders@greenleaf.example>", subject: "Receipt for order #48213", date: ago(3, 18, 40), text: "Thanks for your order. Total: €42.80", seen: true }] },
  },
  work: {
    folders: ["Projects", "Clients"],
    inbox: [
      { from: "Priya Shah <priya.shah@northwind.example>", subject: "Q1 roadmap review: comments by Thursday?", date: ago(0, 10, 2), text: "Hi Alex,\n\nI've shared the Q1 roadmap draft. Could you add your comments on the onboarding and billing sections by Thursday? We'll finalise it in Friday's planning meeting.\n\nThanks,\nPriya" },
      { from: "Tom Becker <tom.becker@fabrikam.example>", subject: "Re: Website copy for the launch", date: ago(0, 9, 47), text: "Thanks Alex, the new homepage copy reads really well. Two small tweaks on the pricing page and we're good to go. I'll send them over this afternoon.\n\nTom" },
      { from: "Fabrikam Billing <billing@fabrikam.example>", subject: "Invoice INV-2049 for December", date: ago(0, 8, 15), text: "Please find invoice INV-2049 for December attached. Amount due: €3,200. Due date: 31 December." },
      { from: "Mailbox Admin <admin@mail-quota-alert.example>", subject: "URGENT: Verify your mailbox storage now", date: ago(0, 5, 50), text: "Your mailbox is almost full and will be suspended. Verify your account immediately to avoid losing messages." },
      { from: "Ticketing <notifications@tracker.example>", subject: "3 issues were assigned to you", date: ago(1, 17, 30), text: "NW-318 Billing page shows wrong currency\nNW-322 Export CSV times out\nNW-325 Update onboarding copy" },
      { from: "Contoso Events <events@contoso.example>", subject: "Your ticket: Product Summit, 14 January", date: ago(1, 12, 0), text: "Your ticket for Product Summit on 14 January is attached. Doors open at 09:00." },
      { from: "Lena Fischer <lena.fischer@northwind.example>", subject: "Lunch tomorrow?", date: ago(2, 12, 10), text: "Fancy grabbing lunch tomorrow? I want to pick your brain about the analytics dashboard.", seen: true },
    ],
    other: { Projects: [{ from: "Priya Shah <priya.shah@northwind.example>", subject: "Kick-off notes", date: ago(6, 15, 0), text: "Notes from the kick-off are in the shared folder.", seen: true }] },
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
  await c.append("Sent", mime({ from: to, to: "Jamie Rivera <jamie.rivera@example.net>", subject: "Re: Book club", date: ago(3, 20, 0), text: "Count me in!", id: `${user}-sent` }), ["\\Seen"]);
  await c.logout();
}
console.log("mail seeded");
