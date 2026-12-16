// Seed a throwaway Dovecot user for the drag-and-drop check: 3 inbox messages + a "Projects" folder.
import { createRequire } from "node:module";
const { ImapFlow } = createRequire("/app/package.json")("imapflow");
const user = process.argv[2];
const c = new ImapFlow({ host: "ui-dovecot", port: 31143, secure: false, tls: { rejectUnauthorized: false }, auth: { user, pass: "pass" }, logger: false });
await c.connect();
await c.mailboxCreate("Projects").catch(() => {});
const extra = Number(process.argv[3] ?? 0); // more messages for multi-select checks
const seed = [["Alice <alice@test>", "Kitchen quote"], ["Bob <bob@test>", "Site visit Thursday"], ["Carol <carol@test>", "Invoice 1042"]];
for (let i = 1; i <= extra; i++) seed.push([`Sender ${i} <s${i}@test>`, `Update ${i}`]);
for (const [from, subject] of seed) {
  await c.append("INBOX", [`From: ${from}`, `To: ${user}@example.com`, `Subject: ${subject}`, `Date: ${new Date().toUTCString()}`, `Message-ID: <${Math.random()}@test>`, "", "Hello"].join("\r\n"));
}
await c.logout();
console.log("seeded");
