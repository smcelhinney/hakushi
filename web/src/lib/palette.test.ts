import { describe, expect, it } from "vitest";
import type { CalEvent } from "../api";
import { looksLikeEmail, matchScore, rank, searchEvents } from "./palette";

const ev = (uid: string, title: string, start: string, extra: Partial<CalEvent> = {}): CalEvent => ({
  id: `${uid}-${start}`, objectId: 1, recurring: false, recurrenceId: null, uid, calendarId: 1, calendar: "Home", colour: null,
  title, start, end: start, allDay: false, location: null, description: null, organizer: null, attendees: [], ...extra,
});

describe("palette matching", () => {
  it("needs every word and prefers word starts", () => {
    expect(matchScore("cal", "Calendar")).toBeGreaterThan(matchScore("cal", "Local folder"));
    expect(matchScore("set app", "Settings: Appearance")).toBeGreaterThan(0);
    expect(matchScore("set zzz", "Settings: Appearance")).toBe(0);
    expect(matchScore("dark", "Switch to dark mode")).toBeGreaterThan(0);
    expect(matchScore("theme", "Switch to dark mode", "theme colour")).toBeGreaterThan(0);
    expect(matchScore("cafe", "Café meetup")).toBeGreaterThan(0);
  });
  it("ranks best first and drops misses", () => {
    const r = rank(["Archive", "Go to Calendar", "Calendars settings"], "cal", (s) => [s]);
    expect(r).toEqual(["Calendars settings", "Go to Calendar"]);
  });
  it("shows the next occurrence of a repeating event, upcoming first", () => {
    const now = new Date("2026-06-10T12:00:00Z");
    const list = [
      ev("standup", "Standup", "2026-06-09T09:00:00Z"),
      ev("standup", "Standup", "2026-06-11T09:00:00Z"),
      ev("standup", "Standup", "2026-06-12T09:00:00Z"),
      ev("retro", "Sprint retro", "2026-06-01T09:00:00Z"),
      ev("dentist", "Dentist", "2026-06-20T09:00:00Z", { location: "Standish Road" }),
    ];
    expect(searchEvents(list, "stand", now).map((e) => e.id)).toEqual(["standup-2026-06-11T09:00:00Z", "dentist-2026-06-20T09:00:00Z"]);
    expect(searchEvents(list, "s", now).at(-1)?.uid).toBe("retro");
    expect(searchEvents(list, "", now)).toEqual([]);
  });
  it("spots email addresses", () => {
    expect(looksLikeEmail("sam@fernbrook.me")).toBe(true);
    expect(looksLikeEmail("sam@")).toBe(false);
  });
});
