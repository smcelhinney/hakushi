// Quick manual check against a local IMAP server: node server/scripts/probe-imap.mjs host port user pass
import { ImapFlow } from "imapflow";
const [host, port, user, pass] = process.argv.slice(2);
const c = new ImapFlow({ host, port: Number(port), secure: false, auth: { user, pass }, logger: false, tls: { rejectUnauthorized: false } });
await c.connect();
console.log("caps:", [...c.capabilities.keys()].filter((k) => /IDLE|CONDSTORE|QRESYNC|MOVE|SPECIAL|UIDPLUS/.test(k)).join(" "));
console.log((await c.list()).map((f) => `${f.path} ${f.specialUse ?? ""}`).join("\n"));
await c.logout();
