import { EventEmitter } from "node:events";
import { DAVClient } from "tsdav";
import type { CalStore } from "./store.js";

export type CalCreds = { serverUrl: string; username: string; password: string };

const PAST_DAYS = 180;
const FUTURE_DAYS = 730;

export function davClient(creds: CalCreds, fetchImpl?: typeof fetch) {
  return new DAVClient({
    serverUrl: creds.serverUrl,
    credentials: { username: creds.username, password: creds.password },
    authMethod: "Basic",
    defaultAccountType: "caldav",
    ...(fetchImpl ? { fetch: fetchImpl } : {}),
  });
}

const nameOf = (displayName: unknown, url: string) =>
  typeof displayName === "string" && displayName.trim() ? displayName.trim() : decodeURIComponent(url.replace(/\/$/, "").split("/").pop() ?? "Calendar");
/** Nextcloud sends #RRGGBBAA; we only need #RRGGBB. */
const colourOf = (c: unknown) => (typeof c === "string" && /^#[0-9a-f]{6}/i.test(c) ? c.slice(0, 7) : null);

/** Log in and list event calendars. Used by "test connection" too. */
export async function listCalendars(creds: CalCreds) {
  const client = davClient(creds);
  await client.login();
  const cals = (await client.fetchCalendars()).filter((c) => !c.components || c.components.includes("VEVENT"));
  return { client, cals };
}

export function describeDavError(err: unknown): string {
  const msg = (err as Error)?.message ?? String(err);
  if (/401|unauthori[sz]ed|invalid credentials/i.test(msg)) return "Login failed. For Nextcloud, use an app password (Settings → Security → Devices & sessions).";
  if (/ENOTFOUND|getaddrinfo/i.test(msg)) return "Server not found. Check the URL.";
  if (/cannot find homeUrl|principal/i.test(msg)) return "Couldn't find calendars at that URL. For Nextcloud use https://your-server/remote.php/dav";
  return msg;
}

/** Keeps one CalDAV account's calendars cached: every 15 minutes, on demand, and skipping calendars whose ctag didn't change. */
export class CalendarSync extends EventEmitter {
  state: "idle" | "syncing" | "error" | "stopped" = "stopped";
  lastError: string | null = null;
  lastSyncAt: Date | null = null;
  private timer?: NodeJS.Timeout;
  private running: Promise<void> | null = null;
  private queued: Promise<void> | null = null;

  constructor(
    readonly accountId: number,
    private store: CalStore,
    private opts: { intervalMs?: number; log?: (m: string) => void } = {},
  ) {
    super();
  }

  start() {
    void this.syncNow();
    this.timer = setInterval(() => void this.syncNow(), this.opts.intervalMs ?? 15 * 60_000);
  }
  stop() {
    clearInterval(this.timer);
    this.state = "stopped";
  }

  syncNow(): Promise<void> {
    this.running ??= this.doSync().finally(() => (this.running = null));
    return this.running;
  }

  /**
   * A sync that starts after this call. One already in progress may have listed the calendar before a write
   * we just made, and would drop that event from the cache until the next sync.
   */
  syncFresh(): Promise<void> {
    if (!this.running) return this.syncNow();
    this.queued ??= this.running.then(() => {
      this.queued = null;
      return this.syncNow();
    });
    return this.queued;
  }

  private async doSync() {
    const creds = this.store.creds(this.accountId);
    if (!creds) return;
    this.state = "syncing";
    try {
      const { client, cals } = await listCalendars(creds);
      this.store.syncCalendarList(
        this.accountId,
        cals.map((c) => ({ url: c.url, name: nameOf(c.displayName, c.url), colour: colourOf(c.calendarColor) })),
      );
      const rows = new Map(this.store.calendars(this.accountId).map((r) => [r.url, r]));
      const start = new Date(Date.now() - PAST_DAYS * 86_400_000).toISOString();
      const end = new Date(Date.now() + FUTURE_DAYS * 86_400_000).toISOString();
      let changed = 0;
      for (const cal of cals) {
        const row = rows.get(cal.url);
        if (!row || (cal.ctag && row.ctag === cal.ctag)) continue;
        const objects = await client.fetchCalendarObjects({ calendar: cal, timeRange: { start, end } });
        const res = this.store.applyObjects(
          row.id,
          objects.filter((o) => typeof o.data === "string").map((o) => ({ url: o.url, etag: o.etag ?? null, ics: o.data as string })),
          this.opts.log,
        );
        this.store.setCtag(row.id, cal.ctag ?? null);
        changed += res.changed + res.removed;
        if (res.changed || res.removed) this.opts.log?.(`[calendar ${this.accountId}] ${row.name}: ${res.changed} changed, ${res.removed} removed`);
      }
      this.state = "idle";
      this.lastError = null;
      this.lastSyncAt = new Date();
      this.store.setStatus(this.accountId, null);
      if (changed) this.emit("changed", this.accountId);
    } catch (err) {
      this.state = "error";
      this.lastError = describeDavError(err);
      this.store.setStatus(this.accountId, this.lastError);
      this.opts.log?.(`[calendar ${this.accountId}] sync failed: ${this.lastError}`);
    }
  }
}

export class CalWriteError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const writeError = (res: Response, what: string) =>
  new CalWriteError(
    res.status,
    res.status === 412
      ? "This event was changed somewhere else since the last sync. Refresh and try again."
      : res.status === 403
        ? "This calendar is read-only."
        : `Couldn't ${what} the event (server said ${res.status}).`,
  );

/** Write operations against one CalDAV account (create, update with If-Match, delete with If-Match). */
export async function calWrite(creds: CalCreds) {
  const client = davClient(creds);
  await client.login();
  return {
    async create(calendarUrl: string, filename: string, ics: string) {
      const res = await client.createCalendarObject({ calendar: { url: calendarUrl }, filename, iCalString: ics });
      if (!res.ok) throw writeError(res, "create");
      return { url: new URL(filename, calendarUrl.endsWith("/") ? calendarUrl : `${calendarUrl}/`).toString(), etag: res.headers.get("etag") };
    },
    async update(url: string, etag: string | null, ics: string) {
      const res = await client.updateCalendarObject({ calendarObject: { url, data: ics, etag: etag ?? undefined } });
      if (!res.ok) throw writeError(res, "save");
      return { etag: res.headers.get("etag") };
    },
    async remove(url: string, etag: string | null) {
      const res = await client.deleteCalendarObject({ calendarObject: { url, etag: etag ?? undefined } });
      if (!res.ok && res.status !== 404) throw writeError(res, "delete");
    },
  };
}

export class CalendarManager {
  private syncs = new Map<number, CalendarSync>();
  constructor(
    private store: CalStore,
    private onChanged: () => void,
    private opts: { intervalMs?: number; log?: (m: string) => void } = {},
  ) {}

  startAll() {
    for (const id of this.store.accountIds()) this.add(id);
  }
  add(id: number) {
    if (this.syncs.has(id)) return;
    const s = new CalendarSync(id, this.store, this.opts);
    s.on("changed", () => this.onChanged());
    this.syncs.set(id, s);
    s.start();
  }
  remove(id: number) {
    this.syncs.get(id)?.stop();
    this.syncs.delete(id);
  }
  refreshAccount(id: number) {
    return this.syncs.get(id)?.syncFresh();
  }
  async refreshAll() {
    await Promise.all([...this.syncs.values()].map((s) => s.syncNow()));
  }
  status() {
    return [...this.syncs.values()].map((s) => ({ accountId: s.accountId, state: s.state, lastError: s.lastError, lastSyncAt: s.lastSyncAt?.toISOString() ?? null }));
  }
  stopAll() {
    for (const s of this.syncs.values()) s.stop();
    this.syncs.clear();
  }
}
