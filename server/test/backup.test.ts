import { describe, expect, it } from "vitest";
import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { openDb } from "../src/db.js";
import { backupNow } from "../src/backup.js";

describe("backups", () => {
  it("writes a readable snapshot once per day and keeps the newest N", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bk-"));
    const db = openDb(join(dir, "live.db"));
    db.prepare("INSERT INTO settings (key, value) VALUES ('hello', 'world')").run();
    const out = join(dir, "backups");

    const f = await backupNow(db, out, 3, "2026-12-01");
    expect(f).toMatch(/inbox-2026-12-01\.db$/);
    const copy = new Database(f!, { readonly: true });
    expect(copy.prepare("SELECT value FROM settings WHERE key = 'hello'").pluck().get()).toBe("world");
    expect(copy.pragma("journal_mode", { simple: true })).toBe("delete");
    copy.close();
    expect(await backupNow(db, out, 3, "2026-12-01")).toBeNull(); // already done today

    for (const d of ["2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05"]) await backupNow(db, out, 3, d);
    expect(readdirSync(out).sort()).toEqual(["inbox-2026-12-03.db", "inbox-2026-12-04.db", "inbox-2026-12-05.db"]);
  });
});
