import { describe, expect, it } from "vitest";
import { expand } from "../src/cal/ics.js";
import { inviteDetails, inviteIcs } from "../src/cal/invite.js";
import { deleteOccurrenceIcs, editIcs, isRecurringIcs, newEventIcs } from "../src/cal/edit.js";

const D = (s: string) => new Date(s);
const titles = (ics: string, a = "2026-12-01", b = "2027-01-31") => expand(ics, D(a), D(b)).map((o) => [o.title, o.start]);

const TZ_SERIES = `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:test\r\nBEGIN:VTIMEZONE\r\nTZID:Europe/Dublin\r\nBEGIN:STANDARD\r\nDTSTART:19701025T020000\r\nRRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU\r\nTZOFFSETFROM:+0100\r\nTZOFFSETTO:+0000\r\nEND:STANDARD\r\nBEGIN:DAYLIGHT\r\nDTSTART:19700329T010000\r\nRRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU\r\nTZOFFSETFROM:+0000\r\nTZOFFSETTO:+0100\r\nEND:DAYLIGHT\r\nEND:VTIMEZONE\r\nBEGIN:VEVENT\r\nUID:yoga\r\nDTSTAMP:20261101T000000Z\r\nDTSTART;TZID=Europe/Dublin:20261202T180000\r\nDTEND;TZID=Europe/Dublin:20261202T190000\r\nRRULE:FREQ=WEEKLY;COUNT=4\r\nSUMMARY:Yoga\r\nBEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:-PT15M\r\nEND:VALARM\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`;

describe("calendar editing", () => {
  it("creates timed, all-day and repeating events that expand correctly", () => {
    const a = newEventIcs({ title: "Dentist", start: "2026-12-17T09:00:00Z", end: "2026-12-17T10:00:00Z", location: "Main St" });
    expect(a.uid).toMatch(/@hakushi$/);
    expect(expand(a.ics, D("2026-12-01"), D("2026-12-31"))).toMatchObject([{ title: "Dentist", start: "2026-12-17T09:00:00.000Z", end: "2026-12-17T10:00:00.000Z", location: "Main St" }]);
    const b = newEventIcs({ title: "Holiday", start: "2026-12-24", end: "2026-12-27", allDay: true });
    expect(expand(b.ics, D("2026-12-01"), D("2026-12-31"))).toMatchObject([{ allDay: true, start: "2026-12-24", end: "2026-12-27" }]);
    const c = newEventIcs({ title: "Bins", start: "2026-12-01T07:00:00Z", end: "2026-12-01T07:15:00Z", repeat: "weekly" });
    expect(isRecurringIcs(c.ics)).toBe(true);
    expect(expand(c.ics, D("2026-12-01"), D("2026-12-29")).length).toBe(4);
  });

  it("edits a single event and keeps unknown properties", () => {
    const { ics } = newEventIcs({ title: "Call", start: "2026-12-17T09:00:00Z", end: "2026-12-17T09:30:00Z" });
    const withAttendee = ics.replace("END:VEVENT", "ATTENDEE:mailto:bob@x.io\r\nEND:VEVENT");
    const edited = editIcs(withAttendee, { title: "Call with Bob", start: "2026-12-18T14:00:00Z", end: "2026-12-18T15:00:00Z", location: "Zoom" });
    expect(expand(edited, D("2026-12-01"), D("2026-12-31"))).toMatchObject([{ title: "Call with Bob", start: "2026-12-18T14:00:00.000Z", location: "Zoom" }]);
    expect(edited).toContain("ATTENDEE:mailto:bob@x.io");
    expect(edited).toMatch(/SEQUENCE:1/);
  });

  it("'this occurrence' creates an exception in the series' time zone (alarm copied)", () => {
    // Second occurrence: Wed 9 Dec 18:00 Dublin = 18:00Z in winter.
    const moved = editIcs(TZ_SERIES, { title: "Yoga (moved)", start: "2026-12-10T19:00:00Z", end: "2026-12-10T20:00:00Z" }, { scope: "this", recurrenceId: "2026-12-09T18:00:00.000Z" });
    expect(moved).toMatch(/RECURRENCE-ID;TZID=Europe\/Dublin:20261209T180000/);
    expect(titles(moved)).toEqual([
      ["Yoga", "2026-12-02T18:00:00.000Z"],
      ["Yoga (moved)", "2026-12-10T19:00:00.000Z"],
      ["Yoga", "2026-12-16T18:00:00.000Z"],
      ["Yoga", "2026-12-23T18:00:00.000Z"],
    ]);
    expect(moved.match(/BEGIN:VALARM/g)?.length).toBe(2);
    // Editing the same occurrence again updates that exception rather than adding another.
    const again = editIcs(moved, { title: "Yoga (moved again)" }, { scope: "this", recurrenceId: "2026-12-09T18:00:00.000Z" });
    expect(again.match(/RECURRENCE-ID/g)?.length).toBe(1);
    expect(titles(again)[1]).toEqual(["Yoga (moved again)", "2026-12-10T19:00:00.000Z"]);
  });

  it("'all events' shifts the whole series by the same amount and renames it", () => {
    const shifted = editIcs(TZ_SERIES, { title: "Evening yoga", start: "2026-12-09T19:30:00Z", end: "2026-12-09T20:30:00Z" }, { scope: "all", recurrenceId: "2026-12-09T18:00:00.000Z" });
    expect(shifted).toMatch(/DTSTART;TZID=Europe\/Dublin:20261202T193000/);
    expect(titles(shifted).map((t) => t[1])).toEqual(["2026-12-02T19:30:00.000Z", "2026-12-09T19:30:00.000Z", "2026-12-16T19:30:00.000Z", "2026-12-23T19:30:00.000Z"]);
    expect(titles(shifted)[0]![0]).toBe("Evening yoga");
  });

  it("deletes one occurrence with an EXDATE in the series' zone, removing any exception for it", () => {
    const moved = editIcs(TZ_SERIES, { title: "x" }, { scope: "this", recurrenceId: "2026-12-16T18:00:00.000Z" });
    const del = deleteOccurrenceIcs(moved, "2026-12-16T18:00:00.000Z");
    expect(del).toMatch(/EXDATE;TZID=Europe\/Dublin:20261216T180000/);
    expect(del).not.toContain("RECURRENCE-ID");
    expect(titles(del).map((t) => t[1])).toEqual(["2026-12-02T18:00:00.000Z", "2026-12-09T18:00:00.000Z", "2026-12-23T18:00:00.000Z"]);
    const allDaySeries = newEventIcs({ title: "Birthday", start: "2026-12-16", end: "2026-12-17", allDay: true, repeat: "yearly" }).ics;
    const skipped = deleteOccurrenceIcs(allDaySeries, "2027-12-16");
    expect(expand(skipped, D("2026-01-01"), D("2029-01-01")).map((o) => o.start)).toEqual(["2026-12-16", "2028-12-16"]);
  });

  const me = { name: "Sam", address: "sam@example.com" };
  const people = (ics: string) => expand(ics, D("2026-12-01"), D("2026-12-31"))[0]!.attendees.map((a) => [a.email, a.status, a.byServer]);

  it("adds and removes invitees, keeping replies, and never asks the server to email them", () => {
    const { ics } = newEventIcs({ title: "Call", start: "2026-12-17T09:00:00Z", end: "2026-12-17T09:30:00Z", invitees: { attendees: [{ name: "Bob, Jr", address: "Bob@example.com" }], organizer: me } });
    expect(ics.replace(/\r\n /g, "")).toMatch(/ATTENDEE;CN="Bob, Jr";.*SCHEDULE-AGENT=CLIENT:mailto:Bob@example.com/);
    const replied = ics.replace(/\r\n /g, "").replace("PARTSTAT=NEEDS-ACTION", "PARTSTAT=ACCEPTED");
    const more = editIcs(replied, { invitees: { attendees: [{ name: "", address: "bob@example.com" }, { name: "", address: "cat@example.com" }, me], organizer: me } });
    expect(people(more)).toEqual([["bob@example.com", "accepted", false], ["cat@example.com", "needs-action", false]]); // the organizer isn't an invitee
    // Edits that don't mention invitees leave them alone; an empty list removes them and the organizer.
    expect(people(editIcs(more, { title: "New title" }))).toHaveLength(2);
    expect(editIcs(more, { invitees: { attendees: [], organizer: me } })).not.toMatch(/ATTENDEE|ORGANIZER/);
  });

  it("keeps invitees on an edited occurrence of a series", () => {
    const series = editIcs(TZ_SERIES, { invitees: { attendees: [{ name: "", address: "bob@example.com" }], organizer: me } });
    const moved = editIcs(series, { title: "Yoga (late)" }, { scope: "this", recurrenceId: "2026-12-09T18:00:00.000Z" });
    expect(expand(moved, D("2026-12-01"), D("2026-12-31")).map((o) => o.attendees.length)).toEqual([1, 1, 1, 1]);
  });

  it("builds an invitation without reminders or server-only parameters", () => {
    const series = editIcs(TZ_SERIES, { location: "Studio 2", invitees: { attendees: [{ name: "", address: "bob@example.com" }], organizer: me } });
    const invite = inviteIcs(series).replace(/\r\n /g, "");
    expect(invite).toMatch(/METHOD:REQUEST/);
    expect(invite).toMatch(/BEGIN:VTIMEZONE/);
    expect(invite).not.toMatch(/VALARM|SCHEDULE-/);
    const d = inviteDetails(series, "Europe/Dublin");
    expect(d).toMatchObject({ uid: "yoga", organizer: "sam@example.com", attendees: ["bob@example.com"] });
    // Some ICU versions put a comma after the weekday.
    expect(d.text.replace("day, ", "day ")).toBe("You're invited to: Yoga\n\nWhen: Wednesday 2 December 2026, 18:00 to 19:00 (Europe/Dublin), repeats weekly\nWhere: Studio 2");
    const when = (start: string, end: string) => /When: (.*)/.exec(inviteDetails(newEventIcs({ title: "x", start, end, allDay: true }).ics, "America/New_York").text)![1]!.replaceAll("day, ", "day ");
    expect(when("2026-12-24", "2026-12-25")).toBe("Thursday 24 December 2026 (all day)");
    expect(when("2026-12-24", "2026-12-27")).toBe("Thursday 24 December 2026 to Saturday 26 December 2026");
  });
});
