import { describe, expect, it } from "vitest";
import { showsAllDay } from "./dates";

describe("showsAllDay", () => {
  it("puts all-day and 24h+ timed events in the all-day row, short timed events in the grid", () => {
    expect(showsAllDay({ allDay: true, start: "2027-01-08", end: "2027-01-09" })).toBe(true);
    expect(showsAllDay({ allDay: false, start: "2026-12-23T00:00:00.000Z", end: "2027-01-07T00:00:00.000Z" })).toBe(true); // multi-day, midnight to midnight
    expect(showsAllDay({ allDay: false, start: "2027-01-05T00:00:00.000Z", end: "2027-01-06T00:00:00.000Z" })).toBe(true); // exactly 24h
    expect(showsAllDay({ allDay: false, start: "2027-01-05T09:00:00.000Z", end: "2027-01-05T10:00:00.000Z" })).toBe(false);
    expect(showsAllDay({ allDay: false, start: "2027-01-05T22:00:00.000Z", end: "2027-01-06T06:00:00.000Z" })).toBe(false); // overnight, under 24h
  });
});
