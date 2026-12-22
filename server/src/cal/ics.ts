import ICAL from "ical.js";

export type Attendee = {
  name: string | null;
  email: string;
  status: "accepted" | "declined" | "tentative" | "needs-action";
  byServer: boolean; // the calendar server emails them; otherwise the app that added them does (RFC 6638 SCHEDULE-AGENT)
};

export type Occurrence = {
  uid: string;
  recurrenceId: string | null; // set for occurrences of recurring events
  title: string;
  start: string; // ISO UTC for timed events, YYYY-MM-DD for all-day
  end: string; // exclusive; same formats
  allDay: boolean;
  location: string | null;
  description: string | null;
  organizer: { name: string | null; email: string } | null;
  attendees: Attendee[]; // without the organizer
};

const MAX_ITERATIONS = 20_000; // guards against huge/unbounded rules (e.g. daily since 2009)

function parse(ics: string) {
  const root = new ICAL.Component(ICAL.parse(ics));
  for (const tz of root.getAllSubcomponents("vtimezone")) {
    try {
      ICAL.TimezoneService.register(tz);
    } catch {
      /* bad VTIMEZONE: times fall back to floating/UTC */
    }
  }
  const vevents = root.getAllSubcomponents("vevent");
  const masters = vevents.filter((v) => !v.hasProperty("recurrence-id"));
  const exceptions = vevents.filter((v) => v.hasProperty("recurrence-id"));
  const events = masters.map((m) => {
    const ev = new ICAL.Event(m);
    for (const ex of exceptions) if (ex.getFirstPropertyValue("uid") === ev.uid) ev.relateException(ex);
    return ev;
  });
  // Exceptions whose master isn't in this object (rare): show as one-off events.
  const orphans = exceptions.filter((ex) => !masters.some((m) => m.getFirstPropertyValue("uid") === ex.getFirstPropertyValue("uid")));
  return { events, orphans: orphans.map((o) => new ICAL.Event(o)) };
}

const dateStr = (t: ICAL.Time) => `${t.year}-${String(t.month).padStart(2, "0")}-${String(t.day).padStart(2, "0")}`;
const toOut = (t: ICAL.Time) => (t.isDate ? dateStr(t) : t.toJSDate().toISOString());
const toMs = (t: ICAL.Time) => (t.isDate ? Date.UTC(t.year, t.month - 1, t.day) : t.toJSDate().getTime());

function endOf(ev: ICAL.Event, start: ICAL.Time): ICAL.Time {
  if (ev.endDate) return ev.endDate;
  const e = start.clone();
  if (start.isDate) e.adjust(1, 0, 0, 0); // all-day without DTEND lasts one day
  return e;
}

/** The email address of an ATTENDEE or ORGANIZER, lower case, or null if it has none. */
export function calAddress(p: ICAL.Property | null | undefined): string | null {
  if (!p) return null;
  const value = [p.getFirstValue(), p.getFirstParameter("email")].map((v) => String(v ?? "").replace(/^mailto:/i, "").trim().toLowerCase());
  return value.find((v) => /^[^\s@/]+@[^\s@/]+$/.test(v)) ?? null;
}

function people(c: ICAL.Component): Pick<Occurrence, "organizer" | "attendees"> {
  const org = c.getFirstProperty("organizer");
  const orgEmail = calAddress(org);
  const attendees: Attendee[] = [];
  for (const p of c.getAllProperties("attendee")) {
    const email = calAddress(p);
    if (!email || email === orgEmail) continue;
    const status = String(p.getFirstParameter("partstat") ?? "").toLowerCase();
    attendees.push({
      name: p.getFirstParameter("cn") || null,
      email,
      status: status === "accepted" || status === "declined" || status === "tentative" ? status : "needs-action",
      byServer: String(p.getFirstParameter("schedule-agent") ?? "SERVER").toUpperCase() === "SERVER",
    });
  }
  return { organizer: orgEmail ? { name: org!.getFirstParameter("cn") || null, email: orgEmail } : null, attendees };
}

function occurrence(ev: ICAL.Event, start: ICAL.Time, end: ICAL.Time, recurrenceId: ICAL.Time | null): Occurrence {
  return {
    uid: ev.uid,
    recurrenceId: recurrenceId ? toOut(recurrenceId) : null,
    title: ev.summary || "(no title)",
    start: toOut(start),
    end: toOut(end),
    allDay: start.isDate,
    location: ev.location || null,
    description: ev.description || null,
    ...people(ev.component),
  };
}

const cancelled = (ev: ICAL.Event) => String(ev.component.getFirstPropertyValue("status") ?? "").toUpperCase() === "CANCELLED";

/** All occurrences overlapping [from, to). All-day events are compared as UTC dates (±1 day slack is fine for display). */
export function expand(ics: string, from: Date, to: Date): Occurrence[] {
  const { events, orphans } = parse(ics);
  const lo = from.getTime();
  const hi = to.getTime();
  const out: Occurrence[] = [];
  const overlaps = (s: ICAL.Time, e: ICAL.Time) => toMs(s) < hi && toMs(e) > lo;

  for (const ev of [...events, ...orphans]) {
    if (cancelled(ev)) continue;
    if (!ev.isRecurring()) {
      const end = endOf(ev, ev.startDate);
      if (overlaps(ev.startDate, end)) out.push(occurrence(ev, ev.startDate, end, null));
      continue;
    }
    const it = ev.iterator();
    for (let i = 0, next = it.next(); next && i < MAX_ITERATIONS; i++, next = it.next()) {
      if (toMs(next) >= hi) break;
      const d = ev.getOccurrenceDetails(next);
      if (cancelled(d.item)) continue;
      if (overlaps(d.startDate, d.endDate)) out.push(occurrence(d.item, d.startDate, d.endDate, d.recurrenceId));
    }
  }
  return out.sort((a, b) => a.start.localeCompare(b.start));
}

/** Range an object can affect, for cheap filtering: null lastEnd = repeats forever. */
export function bounds(ics: string): { uid: string | null; firstStart: string | null; lastEnd: string | null } {
  const { events, orphans } = parse(ics);
  const all = [...events, ...orphans];
  if (!all.length) return { uid: null, firstStart: null, lastEnd: null };
  let first = Infinity;
  let last = -Infinity;
  for (const ev of all) {
    first = Math.min(first, toMs(ev.startDate));
    if (!ev.isRecurring()) {
      last = Math.max(last, toMs(endOf(ev, ev.startDate)));
      continue;
    }
    const rule = ev.component.getFirstPropertyValue("rrule") as ICAL.Recur | null;
    if (!rule || (!rule.until && !rule.count)) return { uid: all[0]!.uid, firstStart: new Date(first).toISOString(), lastEnd: null };
    const it = ev.iterator();
    let lastStart: ICAL.Time | null = null;
    for (let i = 0, next = it.next(); next && i < MAX_ITERATIONS; i++, next = it.next()) lastStart = next;
    if (lastStart) last = Math.max(last, toMs(ev.getOccurrenceDetails(lastStart).endDate));
    for (const ex of ev.exceptions ? Object.values(ev.exceptions) : []) last = Math.max(last, toMs(endOf(ex, ex.startDate)));
  }
  return {
    uid: all[0]!.uid,
    firstStart: new Date(first).toISOString(),
    lastEnd: Number.isFinite(last) ? new Date(last + 86_400_000).toISOString() : null, // +1 day slack for all-day/timezones
  };
}
