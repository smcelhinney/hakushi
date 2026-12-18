export const DAY_MS = 86_400_000;

export const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
export const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n, d.getHours(), d.getMinutes());
export const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
/** Weeks start on Monday. */
export const startOfWeek = (d: Date) => addDays(startOfDay(d), -((d.getDay() + 6) % 7));
export const startOfMonth = (d: Date) => new Date(d.getFullYear(), d.getMonth(), 1);
export const isoDate = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** Event start/end as local Dates. All-day values (YYYY-MM-DD) become local midnight. */
export const parseEventTime = (s: string) => (s.length === 10 ? new Date(`${s}T00:00:00`) : new Date(s));

/**
 * Shown in the all-day row rather than the timed grid: real all-day events, and timed events lasting 24 hours or more
 * (e.g. "midnight 23 Dec – midnight 7 Jan"), as Google and Apple calendars do.
 */
export const showsAllDay = (e: { allDay: boolean; start: string; end: string }) =>
  e.allDay || parseEventTime(e.end).getTime() - parseEventTime(e.start).getTime() >= 24 * 3600_000;

export const fmtTime = (d: Date) => d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
export const minutesIntoDay = (d: Date) => d.getHours() * 60 + d.getMinutes();
