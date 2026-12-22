import { describe, expect, it } from "vitest";
import { bounds, expand } from "../src/cal/ics.js";

const cal = (body: string) => `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:test\r\n${body.trim().split("\n").map((l) => l.trim()).join("\r\n")}\r\nEND:VCALENDAR\r\n`;
const TZ = `
BEGIN:VTIMEZONE
TZID:Europe/Dublin
BEGIN:STANDARD
DTSTART:19701025T020000
RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU
TZOFFSETFROM:+0100
TZOFFSETTO:+0000
END:STANDARD
BEGIN:DAYLIGHT
DTSTART:19700329T010000
RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU
TZOFFSETFROM:+0000
TZOFFSETTO:+0100
END:DAYLIGHT
END:VTIMEZONE`;
const D = (s: string) => new Date(s);

describe("expand", () => {
  it("single timed event with a timezone", () => {
    const ics = cal(`${TZ}
      BEGIN:VEVENT
      UID:a1
      DTSTART;TZID=Europe/Dublin:20260715T090000
      DTEND;TZID=Europe/Dublin:20260715T100000
      SUMMARY:Dentist
      LOCATION:Main St
      END:VEVENT`);
    expect(expand(ics, D("2026-07-13"), D("2026-07-20"))).toEqual([
      { uid: "a1", recurrenceId: null, title: "Dentist", start: "2026-07-15T08:00:00.000Z", end: "2026-07-15T09:00:00.000Z", allDay: false, location: "Main St", description: null, organizer: null, attendees: [] },
    ]);
    expect(expand(ics, D("2026-07-16"), D("2026-07-20"))).toEqual([]);
  });

  it("all-day and multi-day events (DTEND exclusive), and all-day without DTEND", () => {
    const ics = cal(`
      BEGIN:VEVENT
      UID:h1
      DTSTART;VALUE=DATE:20261219
      DTEND;VALUE=DATE:20261222
      SUMMARY:Shoreline Hotel
      END:VEVENT
      BEGIN:VEVENT
      UID:h2
      DTSTART;VALUE=DATE:20261225
      SUMMARY:Christmas
      END:VEVENT`);
    const out = expand(ics, D("2026-12-14"), D("2026-12-28"));
    expect(out.map((o) => [o.title, o.start, o.end, o.allDay])).toEqual([
      ["Shoreline Hotel", "2026-12-19", "2026-12-22", true],
      ["Christmas", "2026-12-25", "2026-12-26", true],
    ]);
  });

  it("weekly recurrence with an EXDATE, a moved occurrence and a cancelled one", () => {
    const ics = cal(`
      BEGIN:VEVENT
      UID:r1
      DTSTART:20261201T100000Z
      DTEND:20261201T103000Z
      RRULE:FREQ=WEEKLY;COUNT=6
      EXDATE:20261208T100000Z
      SUMMARY:Standup
      END:VEVENT
      BEGIN:VEVENT
      UID:r1
      RECURRENCE-ID:20261215T100000Z
      DTSTART:20261216T140000Z
      DTEND:20261216T143000Z
      SUMMARY:Standup (moved)
      END:VEVENT
      BEGIN:VEVENT
      UID:r1
      RECURRENCE-ID:20261222T100000Z
      DTSTART:20261222T100000Z
      DTEND:20261222T103000Z
      STATUS:CANCELLED
      SUMMARY:Standup
      END:VEVENT`);
    const out = expand(ics, D("2026-11-01"), D("2027-02-01"));
    expect(out.map((o) => [o.title, o.start])).toEqual([
      ["Standup", "2026-12-01T10:00:00.000Z"],
      ["Standup (moved)", "2026-12-16T14:00:00.000Z"],
      ["Standup", "2026-12-29T10:00:00.000Z"],
      ["Standup", "2027-01-05T10:00:00.000Z"],
    ]);
    expect(out[1]!.recurrenceId).toBe("2026-12-15T10:00:00.000Z");
  });

  it("open-ended daily rule only expands inside the range", () => {
    const ics = cal(`
      BEGIN:VEVENT
      UID:d1
      DTSTART:20200101T070000Z
      DTEND:20200101T071500Z
      RRULE:FREQ=DAILY
      SUMMARY:Pills
      END:VEVENT`);
    expect(expand(ics, D("2026-12-14T00:00:00Z"), D("2026-12-21T00:00:00Z"))).toHaveLength(7);
  });
});

describe("bounds", () => {
  it("knows when an object stops mattering", () => {
    const once = bounds(cal(`BEGIN:VEVENT\nUID:x\nDTSTART:20261201T100000Z\nDTEND:20261201T110000Z\nEND:VEVENT`));
    expect(once).toMatchObject({ uid: "x", firstStart: "2026-12-01T10:00:00.000Z", lastEnd: "2026-12-02T11:00:00.000Z" });
    const counted = bounds(cal(`BEGIN:VEVENT\nUID:y\nDTSTART:20261201T100000Z\nDTEND:20261201T110000Z\nRRULE:FREQ=WEEKLY;COUNT=3\nEND:VEVENT`));
    expect(counted.lastEnd).toBe("2026-12-16T11:00:00.000Z");
    const forever = bounds(cal(`BEGIN:VEVENT\nUID:z\nDTSTART:20261201T100000Z\nRRULE:FREQ=WEEKLY\nEND:VEVENT`));
    expect(forever.lastEnd).toBeNull();
  });
});
