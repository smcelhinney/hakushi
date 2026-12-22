import { newEventIcs, type EventFields, type Repeat } from "./edit.js";
import type { CalStore } from "./store.js";
import { CalWriteError, calWrite, type CalendarManager } from "./sync.js";

/** Nextcloud's generated birthday calendar and the CalDAV scheduling boxes. */
export const READ_ONLY_CALENDAR = /contact_birthdays|\/inbox\/|\/outbox\//i;

export type NewEvent = Required<Pick<EventFields, "title" | "start" | "end">> & EventFields & { repeat?: Repeat };

/** Create an event on the calendar's server and in the local cache. Returns the cached object's id. */
export async function createEvent(store: CalStore, manager: CalendarManager, calendarId: number, event: NewEvent): Promise<number> {
  const cal = store.calendar(calendarId);
  if (!cal) throw new CalWriteError(404, "calendar not found");
  if (READ_ONLY_CALENDAR.test(cal.url)) throw new CalWriteError(403, "This calendar is read-only.");
  if (new Date(event.end) <= new Date(event.start) && !event.allDay) throw new CalWriteError(400, "The end must be after the start.");
  const creds = store.creds(cal.cal_account_id);
  if (!creds) throw new CalWriteError(404, "calendar account not found");
  const { uid, ics } = newEventIcs(event);
  const w = await calWrite(creds);
  const res = await w.create(cal.url, `${uid.replace(/[^A-Za-z0-9._-]/g, "_")}.ics`, ics);
  const id = store.putObject(cal.id, res.url, res.etag, ics);
  void manager.refreshAccount(cal.cal_account_id);
  return id;
}
