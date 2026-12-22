import ICAL from "ical.js";
import { randomUUID } from "node:crypto";
import type { Address } from "../mail/send.js";
import { calAddress } from "./ics.js";

export type EventFields = {
  title?: string;
  start?: string; // ISO date-time (UTC or offset) for timed events, YYYY-MM-DD for all-day
  end?: string; // exclusive end, same format as start
  allDay?: boolean;
  location?: string | null;
  description?: string | null;
  invitees?: Invitees;
};
/** Everyone invited (replaces the current list), and who invites them if the event has no organizer yet. */
export type Invitees = { attendees: Address[]; organizer: Address };
export type Repeat = "none" | "daily" | "weekly" | "monthly" | "yearly";

const PRODID = "-//Hakushi//EN";

/** ISO / date string → ICAL.Time (UTC for timed, DATE for all-day). */
function toTime(v: string, allDay: boolean): ICAL.Time {
  if (allDay) return ICAL.Time.fromDateString(v.slice(0, 10));
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) throw new Error(`invalid date: ${v}`);
  return ICAL.Time.fromJSDate(d, true);
}

/** An instant (ISO UTC or date) expressed in the same zone/type as `like` (so EXDATE/RECURRENCE-ID match the series). */
function inZoneOf(v: string, like: ICAL.Time): ICAL.Time {
  if (like.isDate) return ICAL.Time.fromDateString(v.slice(0, 10));
  const utc = ICAL.Time.fromJSDate(new Date(v), true);
  if (!like.zone || like.zone === ICAL.Timezone.utcTimezone) return utc;
  if (like.zone === ICAL.Timezone.localTimezone) {
    const local = ICAL.Time.fromJSDate(new Date(v), false); // floating time: wall clock
    return local;
  }
  return utc.convertToZone(like.zone);
}

function setTimeProp(c: ICAL.Component, name: "dtstart" | "dtend" | "recurrence-id", t: ICAL.Time) {
  c.removeAllProperties(name);
  const p = new ICAL.Property(name, c);
  if (t.isDate) p.resetType("date");
  p.setValue(t);
  if (!t.isDate && t.zone && t.zone !== ICAL.Timezone.utcTimezone && t.zone !== ICAL.Timezone.localTimezone && t.zone.tzid) p.setParameter("tzid", t.zone.tzid);
  c.addProperty(p);
}

function setText(c: ICAL.Component, name: string, v: string | null | undefined) {
  if (v === undefined) return;
  c.removeAllProperties(name);
  if (v !== null && v !== "") c.addPropertyWithValue(name, v);
}

function setInvitees(c: ICAL.Component, { attendees, organizer }: Invitees) {
  const add = (name: "attendee" | "organizer", a: Address, params: Record<string, string> = {}) => {
    const p = new ICAL.Property(name, c);
    p.setValue(`mailto:${a.address}`);
    const cn = a.name.replace(/["\p{Cc}]/gu, "").trim();
    if (cn) p.setParameter("cn", cn);
    for (const [k, v] of Object.entries(params)) p.setParameter(k, v);
    c.addProperty(p);
  };
  if (!c.hasProperty("organizer")) add("organizer", organizer);
  const org = calAddress(c.getFirstProperty("organizer"));
  const wanted = new Map(attendees.map((a) => [a.address.toLowerCase(), a]));
  if (org) wanted.delete(org);
  // People already on the event keep their reply; rooms and others without an email address are left alone.
  for (const p of c.getAllProperties("attendee")) {
    const email = calAddress(p);
    if (email && email !== org && !wanted.delete(email)) c.removeProperty(p);
  }
  // SCHEDULE-AGENT=CLIENT: we send the invitation, so the calendar server must not send one as well.
  for (const a of wanted.values()) add("attendee", a, { role: "REQ-PARTICIPANT", partstat: "NEEDS-ACTION", rsvp: "TRUE", "schedule-agent": "CLIENT" });
  if (!c.hasProperty("attendee")) c.removeAllProperties("organizer");
}

function touch(c: ICAL.Component) {
  const now = ICAL.Time.fromJSDate(new Date(), true);
  c.updatePropertyWithValue("dtstamp", now);
  c.updatePropertyWithValue("last-modified", now);
  c.updatePropertyWithValue("sequence", Number(c.getFirstPropertyValue("sequence") ?? 0) + 1);
}

export function parse(ics: string) {
  const root = new ICAL.Component(ICAL.parse(ics));
  for (const tz of root.getAllSubcomponents("vtimezone")) {
    try {
      ICAL.TimezoneService.register(tz);
    } catch {
      /* ignore */
    }
  }
  const vevents = root.getAllSubcomponents("vevent");
  const master = vevents.find((v) => !v.hasProperty("recurrence-id")) ?? vevents[0];
  if (!master) throw new Error("no event in this calendar object");
  return { root, vevents, master };
}

const sameInstant = (a: ICAL.Time, b: ICAL.Time) => a.toJSDate().getTime() === b.toJSDate().getTime() && a.isDate === b.isDate;

/** A brand-new event as an iCalendar object. */
export function newEventIcs(f: Required<Pick<EventFields, "title" | "start" | "end">> & EventFields & { repeat?: Repeat; uid?: string }): { uid: string; ics: string } {
  const uid = f.uid ?? `${randomUUID()}@hakushi`;
  const allDay = !!f.allDay;
  const cal = new ICAL.Component(["vcalendar", [], []]);
  cal.updatePropertyWithValue("prodid", PRODID);
  cal.updatePropertyWithValue("version", "2.0");
  const ev = new ICAL.Component("vevent");
  ev.updatePropertyWithValue("uid", uid);
  ev.updatePropertyWithValue("created", ICAL.Time.fromJSDate(new Date(), true));
  touch(ev);
  ev.updatePropertyWithValue("sequence", 0);
  setTimeProp(ev, "dtstart", toTime(f.start, allDay));
  setTimeProp(ev, "dtend", toTime(f.end, allDay));
  setText(ev, "summary", f.title || "(no title)");
  setText(ev, "location", f.location);
  setText(ev, "description", f.description);
  if (f.invitees) setInvitees(ev, f.invitees);
  if (f.repeat && f.repeat !== "none") ev.addPropertyWithValue("rrule", ICAL.Recur.fromData({ freq: f.repeat.toUpperCase() as "DAILY" }));
  cal.addSubcomponent(ev);
  return { uid, ics: cal.toString() };
}

function applyFields(c: ICAL.Component, f: EventFields, base: { start: ICAL.Time; end: ICAL.Time }) {
  setText(c, "summary", f.title);
  setText(c, "location", f.location);
  setText(c, "description", f.description);
  const allDay = f.allDay ?? base.start.isDate;
  if (f.start !== undefined || f.end !== undefined || f.allDay !== undefined) {
    const start = f.start !== undefined ? toTime(f.start, allDay) : base.start;
    const end = f.end !== undefined ? toTime(f.end, allDay) : base.end;
    setTimeProp(c, "dtstart", start);
    setTimeProp(c, "dtend", end);
    c.removeAllProperties("duration");
  }
}

/**
 * Edit an event. Non-recurring, or scope "all": change the main event (for a series, a time change shifts every
 * occurrence by the same amount and keeps its time zone). Scope "this": add or update an exception for one occurrence.
 */
export function editIcs(ics: string, f: EventFields, opts: { scope: "all" | "this"; recurrenceId?: string | null } = { scope: "all" }): string {
  const { root, vevents, master } = parse(ics);
  const recurring = master.hasProperty("rrule") || master.hasProperty("rdate");
  const ev = new ICAL.Event(master);
  const masterEnd = ev.endDate ?? ev.startDate.clone();

  if (!recurring || opts.scope === "all") {
    if (recurring && opts.recurrenceId && (f.start !== undefined || f.end !== undefined) && f.allDay === undefined) {
      // Shift the series by (new occurrence start − old occurrence start), keep its zone.
      const occStart = inZoneOf(opts.recurrenceId, ev.startDate);
      const newStart = toTime(f.start ?? opts.recurrenceId, ev.startDate.isDate);
      const deltaS = Math.round((newStart.toJSDate().getTime() - occStart.toJSDate().getTime()) / 1000);
      const durS = f.end !== undefined && f.start !== undefined ? Math.round((new Date(f.end).getTime() - new Date(f.start).getTime()) / 1000) : masterEnd.subtractDate(ev.startDate).toSeconds();
      const s = ev.startDate.clone();
      s.adjust(0, 0, 0, deltaS);
      const e = s.clone();
      e.adjust(0, 0, 0, durS);
      setTimeProp(master, "dtstart", s);
      setTimeProp(master, "dtend", e);
      master.removeAllProperties("duration");
      applyFields(master, { title: f.title, location: f.location, description: f.description }, { start: s, end: e });
    } else {
      applyFields(master, f, { start: ev.startDate, end: masterEnd });
    }
    if (f.invitees) for (const v of vevents) setInvitees(v, f.invitees);
    touch(master);
    return root.toString();
  }

  if (!opts.recurrenceId) throw new Error("recurrenceId is required to edit one occurrence");
  const rid = inZoneOf(opts.recurrenceId, ev.startDate);
  let exc = vevents.find((v) => v.hasProperty("recurrence-id") && sameInstant(v.getFirstPropertyValue("recurrence-id") as ICAL.Time, rid));
  let base: { start: ICAL.Time; end: ICAL.Time };
  if (exc) {
    const e = new ICAL.Event(exc);
    base = { start: e.startDate, end: e.endDate ?? e.startDate };
  } else {
    // New exception: copy the series' details, at this occurrence's time.
    exc = new ICAL.Component("vevent");
    for (const name of ["uid", "summary", "location", "description", "transp", "class", "status", "categories", "organizer", "attendee"]) {
      for (const p of master.getAllProperties(name)) exc.addProperty(ICAL.Property.fromString(p.toICALString()));
    }
    for (const alarm of master.getAllSubcomponents("valarm")) exc.addSubcomponent(new ICAL.Component(alarm.toJSON()));
    const durS = masterEnd.subtractDate(ev.startDate).toSeconds();
    const end = rid.clone();
    end.adjust(0, 0, 0, durS);
    setTimeProp(exc, "recurrence-id", rid);
    setTimeProp(exc, "dtstart", rid);
    setTimeProp(exc, "dtend", end);
    base = { start: rid, end };
    root.addSubcomponent(exc);
  }
  applyFields(exc, f, base);
  touch(exc);
  return root.toString();
}

/** Remove one occurrence of a series: EXDATE on the series (in its zone) and drop any exception for it. */
export function deleteOccurrenceIcs(ics: string, recurrenceId: string): string {
  const { root, vevents, master } = parse(ics);
  const start = master.getFirstPropertyValue("dtstart") as ICAL.Time;
  const rid = inZoneOf(recurrenceId, start);
  for (const v of vevents) {
    if (v.hasProperty("recurrence-id") && sameInstant(v.getFirstPropertyValue("recurrence-id") as ICAL.Time, rid)) root.removeSubcomponent(v);
  }
  const p = new ICAL.Property("exdate", master);
  if (rid.isDate) p.resetType("date");
  p.setValue(rid);
  if (!rid.isDate && rid.zone && rid.zone !== ICAL.Timezone.utcTimezone && rid.zone !== ICAL.Timezone.localTimezone && rid.zone.tzid) p.setParameter("tzid", rid.zone.tzid);
  master.addProperty(p);
  touch(master);
  return root.toString();
}

export const isRecurringIcs = (ics: string) => {
  try {
    const { master } = parse(ics);
    return master.hasProperty("rrule") || master.hasProperty("rdate");
  } catch {
    return false;
  }
};
