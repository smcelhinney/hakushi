import { mkdirSync, readdirSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import type { DB } from "./db.js";

const NAME = /^inbox-(\d{4}-\d{2}-\d{2})\.db$/;

/** Snapshot the database (consistent even while in use) to <dir>/inbox-YYYY-MM-DD.db and keep the newest `keep`. */
export async function backupNow(db: DB, dir: string, keep = 14, today = new Date().toISOString().slice(0, 10)): Promise<string | null> {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `inbox-${today}.db`);
  if (existsSync(file)) return null;
  await db.backup(`${file}.part`);
  // Make the copy a single self-contained file (the live DB uses WAL; a backup shouldn't need side files).
  const copy = new Database(`${file}.part`);
  copy.pragma("journal_mode = DELETE");
  copy.close();
  rmSync(file, { force: true });
  // Rename only once complete, so a half-written file never looks like a backup.
  (await import("node:fs")).renameSync(`${file}.part`, file);
  const all = readdirSync(dir).filter((f) => NAME.test(f)).sort();
  for (const old of all.slice(0, Math.max(0, all.length - keep))) {
    for (const suffix of ["", "-wal", "-shm"]) rmSync(join(dir, old + suffix), { force: true });
  }
  return file;
}

/** Daily backups: once at start (if today's is missing), then checked every 6 hours. */
export function startBackups(db: DB, dir: string, opts: { keep?: number; log?: (m: string) => void } = {}) {
  const run = () =>
    backupNow(db, dir, opts.keep)
      .then((f) => f && opts.log?.(`backup written: ${f}`))
      .catch((err) => opts.log?.(`backup failed: ${(err as Error).message}`));
  void run();
  const t = setInterval(run, 6 * 3600_000);
  return () => clearInterval(t);
}
