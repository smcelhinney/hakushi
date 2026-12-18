import type { DB } from "../db.js";
import { normaliseAddress } from "./blocklist.js";

export type TrustedSender = { id: number; pattern: string; createdAt: string };

const isAddress = (v: string) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v);

/** Senders whose mail is never marked spam by AI triage. Matched like the blocklist: case and +tags ignored. */
export function listTrusted(db: DB): TrustedSender[] {
  return (db.prepare("SELECT id, pattern, created_at FROM trusted_senders ORDER BY created_at DESC, id DESC").all() as Array<{ id: number; pattern: string; created_at: string }>).map(
    (r) => ({ id: r.id, pattern: r.pattern, createdAt: r.created_at }),
  );
}

export function isTrusted(db: DB, from: string | null | undefined): boolean {
  if (!from) return false;
  return !!db.prepare("SELECT 1 FROM trusted_senders WHERE pattern = ?").get(normaliseAddress(from));
}

export function addTrusted(db: DB, sender: string): TrustedSender | { error: string } {
  const pattern = normaliseAddress(sender);
  if (!isAddress(pattern)) return { error: "That doesn't look like an email address." };
  db.prepare("INSERT INTO trusted_senders (pattern) VALUES (?) ON CONFLICT (pattern) DO NOTHING").run(pattern);
  return listTrusted(db).find((t) => t.pattern === pattern)!;
}

export function removeTrusted(db: DB, id: number): boolean {
  return db.prepare("DELETE FROM trusted_senders WHERE id = ?").run(id).changes > 0;
}

/** Clear the spam mark on every cached message from this (normalised) sender. Returns how many changed. */
export function clearSpamFrom(db: DB, pattern: string): number {
  const rows = db
    .prepare("SELECT m.id, m.from_addr FROM messages m JOIN triage t ON t.message_id = m.id WHERE t.is_spam = 1")
    .all() as Array<{ id: number; from_addr: string | null }>;
  const ids = rows.filter((r) => r.from_addr && normaliseAddress(r.from_addr) === pattern).map((r) => r.id);
  const upd = db.prepare("UPDATE triage SET is_spam = 0 WHERE message_id = ?");
  db.transaction(() => ids.forEach((id) => upd.run(id)))();
  return ids.length;
}
