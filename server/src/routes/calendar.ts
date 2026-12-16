import { Hono, type Context } from "hono";
import { z } from "zod";
import type { DB } from "../db.js";
import type { Vault } from "../crypto.js";
import type { CalStore } from "../cal/store.js";
import { CalWriteError, calWrite, type CalendarManager, type CalCreds } from "../cal/sync.js";
import { deleteOccurrenceIcs, editIcs, newEventIcs } from "../cal/edit.js";

export type CalTester = (c: CalCreds) => Promise<{ ok: true; calendars: string[] } | { ok: false; error: string }>;

const Creds = z.object({
  preset: z.enum(["nextcloud", "other"]).default("nextcloud"),
  serverUrl: z.string().url(),
  username: z.string().min(1),
  password: z.string().min(1),
  name: z.string().min(1).optional(),
});

/** Nextcloud's CalDAV root is /remote.php/dav; accept the plain server URL too. */
export function normaliseServerUrl(url: string, preset: string): string {
  const u = url.trim().replace(/\/+$/, "");
  if (preset === "nextcloud" && !/\/remote\.php\/dav/.test(u)) return `${u}/remote.php/dav`;
  return u;
}

const Range = z.object({ start: z.string().datetime({ offset: true }).or(z.string().date()), end: z.string().datetime({ offset: true }).or(z.string().date()) });

export function calendarRoutes(deps: { db: DB; vault: Vault; store: CalStore; manager: CalendarManager; test: CalTester }) {
  const { db, vault, store, manager, test } = deps;
  const app = new Hono();

  app.get("/accounts", (c) => {
    const status = new Map(manager.status().map((s) => [s.accountId, s]));
    const rows = db.prepare("SELECT id, name, server_url, username, preset, last_sync_at, last_error FROM cal_accounts ORDER BY id").all() as Array<{
      id: number; name: string; server_url: string; username: string; preset: string | null; last_sync_at: string | null; last_error: string | null;
    }>;
    return c.json(rows.map((r) => ({ id: r.id, name: r.name, serverUrl: r.server_url, username: r.username, preset: r.preset, lastSyncAt: r.last_sync_at, lastError: r.last_error, sync: status.get(r.id) ?? null })));
  });

  app.post("/accounts/test", async (c) => {
    const body = Creds.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "invalid", issues: body.error.issues }, 400);
    return c.json(await test({ ...body.data, serverUrl: normaliseServerUrl(body.data.serverUrl, body.data.preset) }));
  });

  app.post("/accounts", async (c) => {
    const body = Creds.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "invalid", issues: body.error.issues }, 400);
    const serverUrl = normaliseServerUrl(body.data.serverUrl, body.data.preset);
    const t = await test({ serverUrl, username: body.data.username, password: body.data.password });
    if (!t.ok) return c.json({ error: "connection_failed", detail: t.error }, 422);
    const host = new URL(serverUrl).host;
    const info = db
      .prepare("INSERT INTO cal_accounts (name, server_url, username, password_enc, preset) VALUES (?, ?, ?, ?, ?)")
      .run(body.data.name ?? `${body.data.preset === "nextcloud" ? "Nextcloud" : "CalDAV"} (${body.data.username}@${host})`, serverUrl, body.data.username, vault.encrypt(body.data.password), body.data.preset);
    manager.add(Number(info.lastInsertRowid));
    return c.json({ id: Number(info.lastInsertRowid), calendars: t.calendars }, 201);
  });

  app.delete("/accounts/:id{[0-9]+}", (c) => {
    const id = Number(c.req.param("id"));
    manager.remove(id);
    const res = db.prepare("DELETE FROM cal_accounts WHERE id = ?").run(id);
    return res.changes ? c.body(null, 204) : c.json({ error: "not found" }, 404);
  });

  app.get("/calendars", (c) => {
    const rows = db
      .prepare(
        `SELECT c.id, c.name, c.colour, c.visible, a.id AS account_id, a.name AS account_name,
           (SELECT count(*) FROM cal_objects o WHERE o.calendar_id = c.id) AS events
         FROM calendars c JOIN cal_accounts a ON a.id = c.cal_account_id ORDER BY a.id, c.name`,
      )
      .all() as Array<{ id: number; name: string; colour: string | null; visible: number; account_id: number; account_name: string; events: number }>;
    const urls = new Map((db.prepare("SELECT id, url FROM calendars").all() as { id: number; url: string }[]).map((r) => [r.id, r.url]));
    return c.json(
      rows.map((r) => ({
        id: r.id, name: r.name, colour: r.colour, visible: r.visible === 1, accountId: r.account_id, accountName: r.account_name, events: r.events,
        writable: !/contact_birthdays|\/inbox\/|\/outbox\//i.test(urls.get(r.id) ?? ""),
      })),
    );
  });

  app.patch("/calendars/:id{[0-9]+}", async (c) => {
    const body = z
      .object({ visible: z.boolean().optional(), colour: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional() })
      .strict()
      .safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "invalid", issues: body.error.issues }, 400);
    const id = Number(c.req.param("id"));
    if (body.data.visible !== undefined) db.prepare("UPDATE calendars SET visible = ? WHERE id = ?").run(body.data.visible ? 1 : 0, id);
    if (body.data.colour) db.prepare("UPDATE calendars SET colour = ? WHERE id = ?").run(body.data.colour, id);
    return c.json({ ok: true });
  });

  /** Expanded occurrences between start and end (ISO date-times or dates). */
  app.get("/events", (c) => {
    const q = Range.safeParse(c.req.query());
    if (!q.success) return c.json({ error: "invalid", issues: q.error.issues }, 400);
    const from = new Date(q.data.start);
    const to = new Date(q.data.end);
    if (!(to > from) || to.getTime() - from.getTime() > 400 * 86_400_000) return c.json({ error: "range must be positive and at most ~13 months" }, 400);
    return c.json(store.occurrences(from, to));
  });

  // ---------- writing events ----------
  const When = z.string().datetime({ offset: true }).or(z.string().date());
  const Fields = z.object({
    title: z.string().max(500).optional(),
    start: When.optional(),
    end: When.optional(),
    allDay: z.boolean().optional(),
    location: z.string().max(500).nullable().optional(),
    description: z.string().max(20_000).nullable().optional(),
  });
  const READ_ONLY = /contact_birthdays|\/inbox\/|\/outbox\//i; // Nextcloud's generated birthday calendar and scheduling boxes
  const writer = (accountId: number) => {
    const creds = store.creds(accountId);
    if (!creds) throw new CalWriteError(404, "calendar account not found");
    return calWrite(creds);
  };
  const fail = (c: Context, err: unknown) =>
    c.json({ error: (err as Error).message }, (err instanceof CalWriteError && [403, 404, 409, 412].includes(err.status) ? err.status : 502) as 502);

  app.post("/events", async (c) => {
    const body = Fields.extend({ calendarId: z.number().int(), title: z.string().min(1).max(500), start: When, end: When, repeat: z.enum(["none", "daily", "weekly", "monthly", "yearly"]).default("none") }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "invalid", issues: body.error.issues }, 400);
    const cal = store.calendar(body.data.calendarId);
    if (!cal) return c.json({ error: "calendar not found" }, 404);
    if (READ_ONLY.test(cal.url)) return c.json({ error: "This calendar is read-only." }, 403);
    if (new Date(body.data.end) <= new Date(body.data.start) && !body.data.allDay) return c.json({ error: "The end must be after the start." }, 400);
    try {
      const { uid, ics } = newEventIcs(body.data);
      const filename = `${uid.replace(/[^A-Za-z0-9._-]/g, "_")}.ics`;
      const w = await writer(cal.cal_account_id);
      const res = await w.create(cal.url, filename, ics);
      const id = store.putObject(cal.id, res.url, res.etag, ics);
      void manager.refreshAccount(cal.cal_account_id);
      return c.json({ ok: true, objectId: id }, 201);
    } catch (err) {
      return fail(c, err);
    }
  });

  app.patch("/events/:objectId{[0-9]+}", async (c) => {
    const body = Fields.extend({ scope: z.enum(["all", "this"]).default("all"), recurrenceId: z.string().nullable().optional() }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "invalid", issues: body.error.issues }, 400);
    const obj = store.object(Number(c.req.param("objectId")));
    if (!obj) return c.json({ error: "event not found" }, 404);
    if (READ_ONLY.test(obj.calendar_url)) return c.json({ error: "This calendar is read-only." }, 403);
    try {
      const { scope, recurrenceId, ...fields } = body.data;
      const ics = editIcs(obj.ics, fields, { scope, recurrenceId });
      const w = await writer(obj.account_id);
      const res = await w.update(obj.url, obj.etag, ics);
      store.putObject(obj.calendar_id, obj.url, res.etag, ics);
      void manager.refreshAccount(obj.account_id);
      return c.json({ ok: true });
    } catch (err) {
      return fail(c, err);
    }
  });

  app.delete("/events/:objectId{[0-9]+}", async (c) => {
    const scope = c.req.query("scope") === "this" ? "this" : "all";
    const recurrenceId = c.req.query("recurrenceId");
    const obj = store.object(Number(c.req.param("objectId")));
    if (!obj) return c.json({ error: "event not found" }, 404);
    if (READ_ONLY.test(obj.calendar_url)) return c.json({ error: "This calendar is read-only." }, 403);
    try {
      const w = await writer(obj.account_id);
      if (scope === "this" && recurrenceId) {
        const ics = deleteOccurrenceIcs(obj.ics, recurrenceId);
        const res = await w.update(obj.url, obj.etag, ics);
        store.putObject(obj.calendar_id, obj.url, res.etag, ics);
      } else {
        await w.remove(obj.url, obj.etag);
        store.dropObject(obj.id);
      }
      void manager.refreshAccount(obj.account_id);
      return c.json({ ok: true });
    } catch (err) {
      return fail(c, err);
    }
  });

  app.post("/sync", async (c) => {
    await manager.refreshAll();
    return c.json({ ok: true, status: manager.status() });
  });

  return app;
}
