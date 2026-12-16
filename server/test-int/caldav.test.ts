// CalDAV sync against a real server (Radicale in Podman). Run with:
//   podman run -d --name ui-radicale --network ui-test -v <dir with config+users>:/config:ro,Z docker.io/tomsquest/docker-radicale
//   NET=ui-test scripts/node.sh npm run test:imap -w server
import { beforeAll, describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { openDb, type DB } from "../src/db.js";
import { createVault } from "../src/crypto.js";
import { CalStore } from "../src/cal/store.js";
import { CalendarSync, listCalendars, describeDavError } from "../src/cal/sync.js";

const BASE = process.env.CALDAV_TEST_URL ?? "http://ui-radicale:5232";
const USER = "alice";
const PASS = "pass";
const auth = { authorization: `Basic ${Buffer.from(`${USER}:${PASS}`).toString("base64")}` };
const run = randomBytes(3).toString("hex");
const calUrl = (name: string) => `${BASE}/${USER}/${name}-${run}/`;

async function dav(method: string, url: string, body?: string, contentType = "application/xml") {
  const res = await fetch(url, { method, headers: { ...auth, "content-type": contentType }, body });
  if (res.status >= 400) throw new Error(`${method} ${url} → ${res.status} ${await res.text()}`);
  return res;
}
const mkcalendar = (name: string, display: string, colour: string) =>
  dav("MKCALENDAR", calUrl(name), `<?xml version="1.0"?>
<C:mkcalendar xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav" xmlns:I="http://apple.com/ns/ical/">
  <D:set><D:prop><D:displayname>${display}</D:displayname><I:calendar-color>${colour}FF</I:calendar-color>
  <C:supported-calendar-component-set><C:comp name="VEVENT"/></C:supported-calendar-component-set></D:prop></D:set>
</C:mkcalendar>`);
const ics = (uid: string, lines: string) =>
  `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:test\r\nBEGIN:VEVENT\r\nUID:${uid}\r\nDTSTAMP:20261201T000000Z\r\n${lines.trim().split("\n").map((l) => l.trim()).join("\r\n")}\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`;
const put = (cal: string, uid: string, body: string) => dav("PUT", `${calUrl(cal)}${uid}.ics`, body, "text/calendar; charset=utf-8");

// Dates relative to now so they always fall inside the sync window.
const day = (offset: number, h = 9) => {
  const d = new Date(Date.now() + offset * 86_400_000);
  d.setUTCHours(h, 0, 0, 0);
  return d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
};
const date = (offset: number) => day(offset).slice(0, 8);

let db: DB;
let store: CalStore;
let sync: CalendarSync;

beforeAll(async () => {
  await mkcalendar("personal", "Personal", "#22c55e");
  await mkcalendar("work", "Work", "#3b82f6");
  await put("personal", "dentist", ics("dentist", `DTSTART:${day(3, 9)}\nDTEND:${day(3, 10)}\nSUMMARY:Dentist\nLOCATION:Main St`));
  await put("personal", "trip", ics("trip", `DTSTART;VALUE=DATE:${date(5)}\nDTEND;VALUE=DATE:${date(8)}\nSUMMARY:Seaside break`));
  await put("work", "standup", ics("standup", `DTSTART:${day(-14, 10)}\nDTEND:${day(-14, 11)}\nRRULE:FREQ=DAILY\nSUMMARY:Standup`));

  db = openDb(":memory:");
  const vault = createVault(randomBytes(32));
  store = new CalStore(db, vault);
  db.prepare("INSERT INTO cal_accounts (name, server_url, username, password_enc) VALUES ('Test', ?, ?, ?)").run(`${BASE}/`, USER, vault.encrypt(PASS));
  sync = new CalendarSync(1, store);
});

describe("CalDAV sync against Radicale", () => {
  it("rejects a wrong password with a helpful message", async () => {
    await expect(listCalendars({ serverUrl: `${BASE}/`, username: USER, password: "nope" })).rejects.toSatisfy((e) =>
      describeDavError(e).startsWith("Login failed"),
    );
  });

  it("discovers calendars with names and colours, and caches events", async () => {
    await sync.syncNow();
    expect(sync.lastError).toBeNull();
    const cals = db.prepare("SELECT name, colour FROM calendars WHERE url LIKE ? ORDER BY name").all(`%-${run}/`);
    expect(cals).toEqual([{ name: "Personal", colour: "#22c55e" }, { name: "Work", colour: "#3b82f6" }]);
    const from = new Date(Date.now() - 86_400_000);
    const to = new Date(Date.now() + 10 * 86_400_000);
    const occ = store.occurrences(from, to).filter((o) => o.id);
    expect(occ.filter((o) => o.title === "Dentist")).toHaveLength(1);
    expect(occ.find((o) => o.title === "Seaside break")).toMatchObject({ allDay: true, calendar: "Personal", colour: "#22c55e" });
    expect(occ.filter((o) => o.title === "Standup").length).toBeGreaterThanOrEqual(10); // daily, expanded
  });

  it("picks up edits and deletions on the next sync", async () => {
    await put("personal", "dentist", ics("dentist", `DTSTART:${day(3, 14)}\nDTEND:${day(3, 15)}\nSUMMARY:Dentist (moved)`));
    await dav("DELETE", `${calUrl("personal")}trip.ics`);
    await sync.syncNow();
    const occ = store.occurrences(new Date(Date.now() - 86_400_000), new Date(Date.now() + 10 * 86_400_000));
    expect(occ.map((o) => o.title)).toContain("Dentist (moved)");
    expect(occ.map((o) => o.title)).not.toContain("Dentist");
    expect(occ.map((o) => o.title)).not.toContain("Seaside break");
  });

  it("hidden calendars drop out of the default view", async () => {
    db.prepare("UPDATE calendars SET visible = 0 WHERE name = 'Work'").run();
    const occ = store.occurrences(new Date(), new Date(Date.now() + 3 * 86_400_000));
    expect(occ.some((o) => o.title === "Standup")).toBe(false);
    expect(store.occurrences(new Date(), new Date(Date.now() + 3 * 86_400_000), { includeHidden: true }).some((o) => o.title === "Standup")).toBe(true);
  });
});
