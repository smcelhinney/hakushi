import ICAL from "ical.js";
import { parse } from "./edit.js";
import { calAddress } from "./ics.js";

/**
 * The event as an invitation (iTIP REQUEST, RFC 5546) for the invitees' own calendars: everything about the event,
 * minus the owner's reminders and the parameters that only concern their calendar server.
 */
export function inviteIcs(ics: string): string {
  const { root, vevents } = parse(ics);
  root.updatePropertyWithValue("method", "REQUEST");
  const now = ICAL.Time.fromJSDate(new Date(), true);
  for (const ev of vevents) {
    ev.removeAllSubcomponents("valarm");
    ev.updatePropertyWithValue("dtstamp", now);
    for (const p of [...ev.getAllProperties("attendee"), ...ev.getAllProperties("organizer")]) {
      for (const name of ["schedule-agent", "schedule-status", "schedule-force-send"]) p.removeParameter(name);
    }
  }
  return root.toString();
}

export type InviteDetails = { uid: string; title: string; organizer: string | null; attendees: string[]; text: string };

/** Who is invited, and the plain-text version of the invitation, with times in the owner's time zone. */
export function inviteDetails(ics: string, tz: string): InviteDetails {
  const { master } = parse(ics);
  const ev = new ICAL.Event(master);
  const start = ev.startDate;
  const end = ev.endDate ?? start;
  const day = (d: Date, timeZone: string) => d.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone });
  const time = (d: Date) => d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: tz });
  let when: string;
  if (start.isDate) {
    const utc = (t: ICAL.Time, minus = 0) => new Date(Date.UTC(t.year, t.month - 1, t.day - minus));
    const [first, last] = [day(utc(start), "UTC"), day(utc(end, 1), "UTC")]; // DTEND is the day after the last one
    when = end.compare(start) <= 0 || first === last ? `${first} (all day)` : `${first} to ${last}`;
  } else {
    const [s, e] = [start.toJSDate(), end.toJSDate()];
    when = `${day(s, tz)}, ${time(s)} to ${day(s, tz) === day(e, tz) ? "" : `${day(e, tz)}, `}${time(e)} (${tz})`;
  }
  const freq = (master.getFirstPropertyValue("rrule") as ICAL.Recur | null)?.freq?.toLowerCase();
  const title = ev.summary || "(no title)";
  const organizer = calAddress(master.getFirstProperty("organizer"));
  return {
    uid: ev.uid,
    title,
    organizer,
    attendees: master.getAllProperties("attendee").map(calAddress).filter((a): a is string => !!a && a !== organizer),
    text: [`You're invited to: ${title}`, "", `When: ${when}${freq ? `, repeats ${freq}` : ""}`, ...(ev.location ? [`Where: ${ev.location}`] : []), ...(ev.description ? ["", ev.description] : [])].join("\n"),
  };
}
