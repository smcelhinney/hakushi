// Creating, editing and deleting events through the API against Radicale.
import { beforeAll, describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { openDb, type DB } from "../src/db.js";
import { createVault } from "../src/crypto.js";
import { createApp } from "../src/app.js";
import { CalStore } from "../src/cal/store.js";
import { CalendarManager } from "../src/cal/sync.js";
import { McpSettings } from "../src/mcp/settings.js";
import type { SyncControl } from "../src/mail/sync-manager.js";

const BASE = process.env.CALDAV_TEST_URL ?? "http://ui-radicale:5232";
const auth = { authorization: `Basic ${Buffer.from("alice:pass").toString("base64")}` };
const RUN = randomBytes(3).toString("hex");
const CAL = `${BASE}/alice/write-${RUN}/`;
const SERIES = `Standup-${RUN}`; // unique, so other test files' events on the same server never match
const TOKEN = "t".repeat(40);
const noSync: SyncControl = { add() {}, async remove() {}, get: () => undefined, status: () => [], subscribe: () => () => {}, notify() {} };
const vault = createVault(randomBytes(32));
let db: DB, store: CalStore, manager: CalendarManager, app: ReturnType<typeof createApp>, calendarId: number;

const api = async (method: string, path: string, body?: unknown) => {
  const r = await app.request(path, { method, headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: (await r.json().catch(() => null)) as any };
};
const events = async (start = "2026-12-01T00:00:00Z", end = "2027-01-31T00:00:00Z") => (await api("GET", `/api/cal/events?start=${start}&end=${end}`)).json as any[];
/** What the CalDAV server actually holds (bypassing our cache). */
const serverIcs = async () => {
  const r = await fetch(CAL, { method: "PROPFIND", headers: { ...auth, depth: "1" } });
  const hrefs = [...(await r.text()).matchAll(/<(?:D:|)href>([^<]+\.ics)<\//gi)].map((m) => m[1]!);
  return Promise.all(hrefs.map(async (h) => (await fetch(new URL(h, BASE), { headers: auth })).text()));
};

beforeAll(async () => {
  const mk = await fetch(CAL, { method: "MKCALENDAR", headers: { ...auth, "content-type": "application/xml" }, body: `<?xml version="1.0"?><C:mkcalendar xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><D:set><D:prop><D:displayname>Write test</D:displayname></D:prop></D:set></C:mkcalendar>` });
  expect(mk.status).toBe(201);
  db = openDb(":memory:");
  store = new CalStore(db, vault);
  manager = new CalendarManager(store, () => {});
  db.prepare("INSERT INTO cal_accounts (name, server_url, username, password_enc) VALUES ('R', ?, 'alice', ?)").run(`${BASE}/`, vault.encrypt("pass"));
  manager.add(1);
  await manager.refreshAccount(1);
  app = createApp({ backgroundFetch: null, db, vault, ownerToken: TOKEN, testImap: async () => ({ ok: true, folders: [] }), sync: noSync, cal: { store, manager, test: async () => ({ ok: true, calendars: [] }) } });
  calendarId = (db.prepare("SELECT id FROM calendars WHERE url LIKE ?").get(`%/write-${RUN}/`) as { id: number }).id;
});

describe("calendar writes against Radicale", () => {
  let dentist: number;

  it("creates an event on the server", async () => {
    const r = await api("POST", "/api/cal/events", { calendarId, title: "Dentist", start: "2026-12-17T09:00:00Z", end: "2026-12-17T10:00:00Z", location: "Main St" });
    expect(r.status).toBe(201);
    dentist = r.json.objectId;
    expect((await events()).find((e) => e.title === "Dentist")).toMatchObject({ start: "2026-12-17T09:00:00.000Z", location: "Main St", recurring: false });
    expect((await serverIcs()).some((s) => s.includes("SUMMARY:Dentist"))).toBe(true);
  });

  it("edits it (server copy changes too)", async () => {
    await manager.refreshAccount(1); // pick up the server's etag
    const r = await api("PATCH", `/api/cal/events/${dentist}`, { title: "Dentist (moved)", start: "2026-12-18T14:00:00Z", end: "2026-12-18T15:00:00Z" });
    expect(r.status).toBe(200);
    expect((await events()).find((e) => e.objectId === dentist)).toMatchObject({ title: "Dentist (moved)", start: "2026-12-18T14:00:00.000Z" });
    expect((await serverIcs()).some((s) => s.includes("SUMMARY:Dentist (moved)"))).toBe(true);
  });

  it("refuses a stale edit (changed elsewhere) instead of overwriting", async () => {
    db.prepare("UPDATE cal_objects SET etag = '\"stale\"' WHERE id = ?").run(dentist);
    const r = await api("PATCH", `/api/cal/events/${dentist}`, { title: "Should not win" });
    expect(r.status).toBe(412);
    expect((await serverIcs()).some((s) => s.includes("Should not win"))).toBe(false);
    await manager.refreshAccount(1);
  });

  it("moves one occurrence of a series and deletes another", async () => {
    const r = await api("POST", "/api/cal/events", { calendarId, title: SERIES, start: "2026-12-14T10:00:00Z", end: "2026-12-14T10:15:00Z", repeat: "daily" });
    const id = r.json.objectId;
    await manager.refreshAccount(1);
    const week = async () => (await events("2026-12-14T00:00:00Z", "2026-12-19T00:00:00Z")).filter((e) => e.calendarId === calendarId && e.title.startsWith(SERIES));
    expect((await week()).length).toBe(5);
    const tue = (await week())[1];
    expect(tue.recurring).toBe(true);
    expect((await api("PATCH", `/api/cal/events/${id}`, { scope: "this", recurrenceId: tue.recurrenceId, title: `${SERIES} (late)`, start: "2026-12-15T11:00:00Z", end: "2026-12-15T11:15:00Z" })).status).toBe(200);
    await manager.refreshAccount(1);
    const thu = (await week())[3];
    expect((await api("DELETE", `/api/cal/events/${id}?scope=this&recurrenceId=${encodeURIComponent(thu.recurrenceId)}`)).status).toBe(200);
    await manager.refreshAccount(1);
    expect((await week()).map((e) => [e.title.replace(SERIES, "S"), e.start.slice(0, 16)])).toEqual([
      ["S", "2026-12-14T10:00"],
      ["S (late)", "2026-12-15T11:00"],
      ["S", "2026-12-16T10:00"],
      ["S", "2026-12-18T10:00"],
    ]);
    // Delete the whole series.
    expect((await api("DELETE", `/api/cal/events/${id}?scope=all`)).status).toBe(200);
    await manager.refreshAccount(1);
    expect((await week()).length).toBe(0);
    expect((await serverIcs()).some((s) => s.includes(`SUMMARY:${SERIES}`))).toBe(false);
  });

  it("MCP create_event adds timed and all-day events", async () => {
    new McpSettings(db).setAllowWrites(true);
    const client = new Client({ name: "t", version: "1" });
    await client.connect(new StreamableHTTPClientTransport(new URL("http://hub.local/mcp"), {
      fetch: (url, init) => app.request(String(url), init as RequestInit) as Promise<Response>,
      requestInit: { headers: { authorization: `Bearer ${TOKEN}` } },
    }));
    const create = async (args: Record<string, unknown>) => {
      const r = await client.callTool({ name: "create_event", arguments: { calendar: String(calendarId), ...args } });
      expect(r.isError, JSON.stringify(r.content)).toBeFalsy();
    };
    await create({ title: `Lunch-${RUN}`, start: "2026-12-21T12:30:00+01:00", location: "Main St" });
    await create({ title: `Trip-${RUN}`, start: "2026-12-28", end: "2026-12-31" });
    await create({ title: `Day off-${RUN}`, start: "2026-12-24" });
    await manager.refreshAccount(1);
    const find = async (t: string) => (await events()).find((e) => e.title === `${t}-${RUN}`);
    expect(await find("Lunch")).toMatchObject({ start: "2026-12-21T11:30:00.000Z", end: "2026-12-21T12:30:00.000Z", allDay: false, location: "Main St" });
    expect(await find("Trip")).toMatchObject({ start: "2026-12-28", end: "2026-12-31", allDay: true });
    expect(await find("Day off")).toMatchObject({ start: "2026-12-24", end: "2026-12-25", allDay: true });
    expect((await serverIcs()).some((s) => s.includes(`SUMMARY:Lunch-${RUN}`))).toBe(true);
    await client.close();
  });

  it("invites people by email, resends, and leaves other people's events alone", async () => {
    const SMTP = process.env.SMTP_TEST_HOST ?? "ui-mailpit";
    const sam = `sam-${RUN}@example.com`;
    const accountId = Number(db.prepare(`INSERT INTO accounts (name, email, imap_host, imap_port, username, password_enc, smtp_host, smtp_port, smtp_secure, from_name)
      VALUES ('Sam', ?, 'imap.example.com', 993, 'sam', ?, ?, 1025, 0, 'Sam Test')`).run(sam, vault.encrypt("pass"), SMTP).lastInsertRowid);
    const post = (path: string, body: unknown, method = "POST") => api(method, path, body);
    const mails = async () => {
      const q = encodeURIComponent(`from:${sam}`);
      const list = ((await (await fetch(`http://${SMTP}:8025/api/v1/search?query=${q}`)).json()) as any).messages as any[];
      return Promise.all(list.map(async (m) => ({ subject: m.Subject, to: m.To.map((t: any) => t.Address).sort(), raw: await (await fetch(`http://${SMTP}:8025/api/v1/message/${m.ID}/raw`)).text() })));
    };

    // Created without invitees (as an MCP client would), then invited from the editor.
    const title = `Review-${RUN}`;
    const { json: { objectId } } = await post("/api/cal/events", { calendarId, title, start: "2026-12-22T09:00:00Z", end: "2026-12-22T10:00:00Z" });
    expect((await post(`/api/cal/events/${objectId}/invites`, {})).status).toBe(400); // nobody to invite
    const patch = (body: object) => post(`/api/cal/events/${objectId}`, body, "PATCH");
    expect((await patch({ attendees: ["not an address"], inviteFrom: accountId })).status).toBe(400);
    expect((await patch({ attendees: ["bob@example.com"] })).status).toBe(400); // no account chosen
    expect((await patch({ attendees: ["Bob <bob@example.com>", "cat@example.com"], inviteFrom: accountId })).status).toBe(200);
    expect(await mails()).toHaveLength(0); // saving alone emails nobody
    expect((await serverIcs()).find((s) => s.includes(title))!.replace(/\r?\n /g, "").match(/SCHEDULE-AGENT=CLIENT/g)).toHaveLength(2);

    const sent = await post(`/api/cal/events/${objectId}/invites`, { tz: "Europe/Dublin" });
    expect(sent.json).toMatchObject({ ok: true, rejected: [] });
    const [first] = await mails();
    expect(first).toMatchObject({ subject: `Invitation: ${title}`, to: ["bob@example.com", "cat@example.com"] });
    expect(first!.raw).toMatch(/Content-Type: text\/calendar;[^]*?method=REQUEST/i);

    // Resend to one person; addresses that aren't on the event are never emailed.
    expect((await post(`/api/cal/events/${objectId}/invites`, { to: ["bob@example.com", "stranger@example.com"] })).status).toBe(200);
    const all = await mails();
    expect(all).toHaveLength(2);
    expect(all.find((m) => m.subject === `Updated invitation: ${title}`)!.to).toEqual(["bob@example.com"]);
    const listed = (await events()).find((e) => e.title === title);
    expect(listed.attendees.map((a: any) => [a.email, !!a.invitedAt])).toEqual([["bob@example.com", true], ["cat@example.com", true]]);

    // An event organised by someone else can't be changed or sent on their behalf.
    const theirs = store.object(objectId)!;
    db.prepare("UPDATE cal_objects SET ics = ? WHERE id = ?").run(theirs.ics.replace(/\r?\n /g, "").replace(`mailto:${sam}`, "mailto:boss@example.net"), objectId);
    expect((await patch({ attendees: [] })).status).toBe(403);
    expect((await post(`/api/cal/events/${objectId}/invites`, {})).status).toBe(403);
    expect(await mails()).toHaveLength(2);
  });
});
