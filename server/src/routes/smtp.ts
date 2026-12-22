import type { DB } from "../db.js";
import type { Vault } from "../crypto.js";
import type { SyncControl } from "../mail/sync-manager.js";
import type { SmtpCreds } from "../mail/send.js";
import { smtpSavesSent } from "../imap/presets.js";
import { HttpError } from "./mail.js";

export type SendingAccount = {
  id: number; name: string; email: string; username: string; password_enc: string;
  smtp_host: string | null; smtp_port: number | null; smtp_secure: number; from_name: string | null;
};

/** An account that can send mail. Throws an HttpError with a user-facing message otherwise. */
export function sendingAccount(db: DB, id: number): SendingAccount {
  const a = db.prepare("SELECT id, name, email, username, password_enc, smtp_host, smtp_port, smtp_secure, from_name FROM accounts WHERE id = ?").get(id) as SendingAccount | undefined;
  if (!a) throw new HttpError(404, "account not found");
  if (!a.smtp_host) throw new HttpError(422, "Set the outgoing (SMTP) server for this account in Settings → Accounts.");
  return a;
}

export const smtpCreds = (vault: Vault, a: SendingAccount): SmtpCreds => ({
  host: a.smtp_host!, port: a.smtp_port ?? 465, secure: a.smtp_secure === 1, username: a.username, password: vault.decrypt(a.password_enc),
});

/** Put a copy in the Sent folder, unless the provider files sent mail itself (Gmail, Yahoo and AOL do). */
export async function fileInSent(sync: SyncControl, a: SendingAccount, copy: Buffer): Promise<boolean> {
  if (smtpSavesSent(a.smtp_host!)) return true;
  const s = sync.get(a.id);
  return s ? s.appendToSent(copy).then(() => true, () => false) : false;
}
