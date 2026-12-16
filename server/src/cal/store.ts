import type { DB } from "../db.js";
import type { Vault } from "../crypto.js";
import { bounds, expand, type Occurrence } from "./ics.js";

export type CalRow = { id: number; cal_account_id: number; url: string; name: string; colour: string | null; visible: number; ctag: string | null };
export type CalOccurrence = Occurrence & { id: string; objectId: number; recurring: boolean; calendarId: number; calendar: string; colour: string | null };

export class CalStore {
  constructor(
    readonly db: DB,
    private vault: Vault,
  ) {}

  accountIds(): number[] {
    return (this.db.prepare("SELECT id FROM cal_accounts ORDER BY id").all() as { id: number }[]).map((r) => r.id);
  }

  creds(id: number): { serverUrl: string; username: string; password: string } | null {
    const r = this.db.prepare("SELECT server_url, username, password_enc FROM cal_accounts WHERE id = ?").get(id) as
      | { server_url: string; username: string; password_enc: string }
      | undefined;
    return r ? { serverUrl: r.server_url, username: r.username, password: this.vault.decrypt(r.password_enc) } : null;
  }

  setStatus(id: number, error: string | null) {
    this.db
      .prepare("UPDATE cal_accounts SET last_error = ?, last_sync_at = CASE WHEN ? IS NULL THEN datetime('now') ELSE last_sync_at END WHERE id = ?")
      .run(error, error, id);
  }

  calendars(accountId: number): CalRow[] {
    return this.db.prepare("SELECT * FROM calendars WHERE cal_account_id = ?").all(accountId) as CalRow[];
  }

  /** Mirror the server's calendar list (keeps the user's visibility/colour choices). */
  syncCalendarList(accountId: number, list: Array<{ url: string; name: string; colour: string | null }>) {
    const upsert = this.db.prepare(
      `INSERT INTO calendars (cal_account_id, url, name, colour) VALUES (?, ?, ?, ?)
       ON CONFLICT (cal_account_id, url) DO UPDATE SET name = excluded.name, colour = COALESCE(calendars.colour, excluded.colour)`,
    );
    this.db.transaction(() => {
      for (const c of list) upsert.run(accountId, c.url, c.name, c.colour);
      const keep = new Set(list.map((c) => c.url));
      for (const row of this.calendars(accountId)) if (!keep.has(row.url)) this.db.prepare("DELETE FROM calendars WHERE id = ?").run(row.id);
    })();
  }

  setCtag(calendarId: number, ctag: string | null) {
    this.db.prepare("UPDATE calendars SET ctag = ? WHERE id = ?").run(ctag, calendarId);
  }

  etags(calendarId: number): Map<string, string | null> {
    const rows = this.db.prepare("SELECT url, etag FROM cal_objects WHERE calendar_id = ?").all(calendarId) as { url: string; etag: string | null }[];
    return new Map(rows.map((r) => [r.url, r.etag]));
  }

  /** Apply a full listing of a calendar's objects: upsert changed ones, delete the rest. Returns counts. */
  applyObjects(calendarId: number, objects: Array<{ url: string; etag: string | null; ics: string }>, log: (m: string) => void = () => {}) {
    const known = this.etags(calendarId);
    const upsert = this.db.prepare(
      `INSERT INTO cal_objects (calendar_id, url, etag, uid, ics, first_start, last_end) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (calendar_id, url) DO UPDATE SET etag = excluded.etag, uid = excluded.uid, ics = excluded.ics,
         first_start = excluded.first_start, last_end = excluded.last_end`,
    );
    let changed = 0;
    let removed = 0;
    this.db.transaction(() => {
      for (const o of objects) {
        if (o.etag && known.get(o.url) === o.etag) continue;
        try {
          const b = bounds(o.ics);
          upsert.run(calendarId, o.url, o.etag, b.uid, o.ics, b.firstStart, b.lastEnd);
          changed++;
        } catch (err) {
          log(`skipping unparseable event ${o.url}: ${(err as Error).message}`);
        }
      }
      const present = new Set(objects.map((o) => o.url));
      for (const url of known.keys()) {
        if (!present.has(url)) {
          this.db.prepare("DELETE FROM cal_objects WHERE calendar_id = ? AND url = ?").run(calendarId, url);
          removed++;
        }
      }
    })();
    return { changed, removed };
  }

  object(id: number) {
    return this.db
      .prepare(
        `SELECT o.id, o.url, o.etag, o.ics, o.calendar_id, c.url AS calendar_url, c.name AS calendar_name, c.cal_account_id AS account_id
         FROM cal_objects o JOIN calendars c ON c.id = o.calendar_id WHERE o.id = ?`,
      )
      .get(id) as { id: number; url: string; etag: string | null; ics: string; calendar_id: number; calendar_url: string; calendar_name: string; account_id: number } | undefined;
  }

  calendar(id: number) {
    return this.db.prepare("SELECT * FROM calendars WHERE id = ?").get(id) as CalRow | undefined;
  }

  /** Record one object right after we wrote it (the next sync confirms it). Returns its id. */
  putObject(calendarId: number, url: string, etag: string | null, ics: string): number {
    const b = bounds(ics);
    this.db
      .prepare(
        `INSERT INTO cal_objects (calendar_id, url, etag, uid, ics, first_start, last_end) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (calendar_id, url) DO UPDATE SET etag = excluded.etag, uid = excluded.uid, ics = excluded.ics, first_start = excluded.first_start, last_end = excluded.last_end`,
      )
      .run(calendarId, url, etag, b.uid, ics, b.firstStart, b.lastEnd);
    // Force the next sync to re-read this calendar.
    this.db.prepare("UPDATE calendars SET ctag = NULL WHERE id = ?").run(calendarId);
    return (this.db.prepare("SELECT id FROM cal_objects WHERE calendar_id = ? AND url = ?").get(calendarId, url) as { id: number }).id;
  }

  dropObject(id: number) {
    const r = this.db.prepare("SELECT calendar_id FROM cal_objects WHERE id = ?").get(id) as { calendar_id: number } | undefined;
    this.db.prepare("DELETE FROM cal_objects WHERE id = ?").run(id);
    if (r) this.db.prepare("UPDATE calendars SET ctag = NULL WHERE id = ?").run(r.calendar_id);
  }

  /** Expanded occurrences in [from, to) for visible calendars (or all). */
  occurrences(from: Date, to: Date, opts: { includeHidden?: boolean } = {}): CalOccurrence[] {
    const rows = this.db
      .prepare(
        `SELECT o.id, o.ics, c.id AS calendar_id, c.name AS calendar, c.colour FROM cal_objects o JOIN calendars c ON c.id = o.calendar_id
         WHERE ${opts.includeHidden ? "1=1" : "c.visible = 1"}
           AND (o.first_start IS NULL OR o.first_start < ?) AND (o.last_end IS NULL OR o.last_end > ?)`,
      )
      .all(new Date(to.getTime() + 86_400_000).toISOString(), new Date(from.getTime() - 86_400_000).toISOString()) as Array<{
      id: number;
      ics: string;
      calendar_id: number;
      calendar: string;
      colour: string | null;
    }>;
    const out: CalOccurrence[] = [];
    for (const r of rows) {
      let occ: Occurrence[];
      try {
        occ = expand(r.ics, from, to);
      } catch {
        continue;
      }
      const recurring = /\nRRULE[:;]|\nRDATE[:;]/.test(r.ics);
      for (const o of occ) out.push({ ...o, id: `${r.id}:${o.recurrenceId ?? ""}`, objectId: r.id, recurring, calendarId: r.calendar_id, calendar: r.calendar, colour: r.colour });
    }
    return out.sort((a, b) => a.start.localeCompare(b.start));
  }
}
