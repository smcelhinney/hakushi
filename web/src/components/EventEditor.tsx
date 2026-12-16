import { useEffect, useState } from "react";
import { api, ApiError, type CalEvent, type Calendar } from "../api";
import { addDays, isoDate, parseEventTime } from "../lib/dates";
import { IconClose } from "./Icons";

export type EditorTarget =
  | { mode: "new"; start: Date; end: Date; allDay: boolean }
  | { mode: "edit"; event: CalEvent };

const hhmm = (d: Date) => `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
const LAST_CAL = "ui.lastCalendar";

/** Asks "this event or all events?" for recurring events; resolves null if cancelled. */
function ScopeChoice({ verb, onPick }: { verb: string; onPick: (s: "this" | "all" | null) => void }) {
  return (
    <div className="scope-choice" role="dialog" aria-label={`${verb} recurring event`}>
      <p><strong>{verb} a repeating event</strong></p>
      <div className="btn-row">
        <button type="button" className="btn" onClick={() => onPick("this")}>Only this event</button>
        <button type="button" className="btn" onClick={() => onPick("all")}>All events</button>
        <button type="button" className="btn ghost small" onClick={() => onPick(null)}>Cancel</button>
      </div>
    </div>
  );
}

export function EventEditor({ target, calendars, onDone, onClose }: { target: EditorTarget; calendars: Calendar[]; onDone: () => void; onClose: () => void }) {
  const writable = calendars.filter((c) => c.writable);
  const ev = target.mode === "edit" ? target.event : null;
  const initStart = ev ? parseEventTime(ev.start) : (target as Extract<EditorTarget, { mode: "new" }>).start;
  const initEndExclusive = ev ? parseEventTime(ev.end) : (target as Extract<EditorTarget, { mode: "new" }>).end;
  const initAllDay = ev ? ev.allDay : (target as Extract<EditorTarget, { mode: "new" }>).allDay;
  // All-day end dates are shown inclusive ("24–26 Dec"); the server stores them exclusive.
  const initEnd = initAllDay ? addDays(initEndExclusive, -1) : initEndExclusive;

  const [title, setTitle] = useState(ev?.title ?? "");
  const [calendarId, setCalendarId] = useState<number>(() => {
    if (ev) return ev.calendarId;
    const last = Number(localStorage.getItem(LAST_CAL));
    return writable.find((c) => c.id === last)?.id ?? writable.find((c) => c.visible)?.id ?? writable[0]?.id ?? 0;
  });
  const [allDay, setAllDay] = useState(initAllDay);
  const [startDate, setStartDate] = useState(isoDate(initStart));
  const [startTime, setStartTime] = useState(hhmm(initStart));
  const [endDate, setEndDate] = useState(isoDate(initEnd));
  const [endTime, setEndTime] = useState(hhmm(initEnd));
  const [repeat, setRepeat] = useState("none");
  const [location, setLocation] = useState(ev?.location ?? "");
  const [notes, setNotes] = useState(ev?.description ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState<null | "save" | "delete">(null);

  useEffect(() => {
    const on = (k: KeyboardEvent) => k.key === "Escape" && onClose();
    addEventListener("keydown", on);
    return () => removeEventListener("keydown", on);
  }, [onClose]);

  const times = () => {
    if (allDay) return { start: startDate, end: isoDate(addDays(new Date(`${endDate}T00:00:00`), 1)) };
    return { start: new Date(`${startDate}T${startTime}`).toISOString(), end: new Date(`${endDate}T${endTime}`).toISOString() };
  };
  const valid = () => {
    const t = times();
    if (!title.trim()) return "Add a title.";
    if (allDay ? t.end <= t.start : new Date(t.end) <= new Date(t.start)) return "The end must be after the start.";
    return null;
  };
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      onDone();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Something went wrong.");
    } finally {
      setBusy(false);
    }
  };
  const save = (scope: "this" | "all" = "all") => {
    const problem = valid();
    if (problem) return setError(problem);
    const t = times();
    const fields = { title: title.trim(), start: t.start, end: t.end, allDay, location: location.trim() || null, description: notes.trim() || null };
    if (!ev) {
      try {
        localStorage.setItem(LAST_CAL, String(calendarId));
      } catch {
        /* ignore */
      }
      return run(() => api.createEvent({ ...fields, calendarId, repeat }));
    }
    return run(() => api.updateEvent(ev.objectId, { ...fields, scope, recurrenceId: ev.recurrenceId }));
  };
  const remove = (scope: "this" | "all" = "all") => ev && run(() => api.deleteEvent(ev.objectId, scope, ev.recurrenceId));

  const cal = calendars.find((c) => c.id === calendarId);
  return (
    <div className="modal-backdrop light" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form
        className="ev-editor"
        role="dialog"
        aria-label={ev ? "Edit event" : "New event"}
        onSubmit={(e) => {
          e.preventDefault();
          if (ev?.recurring) setAsking("save");
          else void save();
        }}
      >
        <header className="cmp-head">
          <strong className="grow">{ev ? "Edit event" : "New event"}</strong>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close"><IconClose /></button>
        </header>
        <div className="ev-form">
          <input className="ev-title-input" autoFocus placeholder="Title" value={title} onChange={(e) => setTitle(e.target.value)} />
          <label className="ev-row">
            <span>Calendar</span>
            {ev ? (
              <span className="ev-cal"><span className="cal-swatch" style={{ background: cal?.colour ?? "#3b82f6", borderColor: cal?.colour ?? "#3b82f6" }} />{ev.calendar}</span>
            ) : (
              <select value={calendarId} onChange={(e) => setCalendarId(Number(e.target.value))}>
                {writable.map((c) => <option key={c.id} value={c.id}>{c.name} · {c.accountName}</option>)}
              </select>
            )}
          </label>
          <label className="ev-row check"><input type="checkbox" checked={allDay} onChange={(e) => setAllDay(e.target.checked)} /> All day</label>
          <div className="ev-row">
            <span>Starts</span>
            <input type="date" value={startDate} onChange={(e) => { setStartDate(e.target.value); if (e.target.value > endDate) setEndDate(e.target.value); }} required />
            {!allDay && <input type="time" value={startTime} onChange={(e) => setStartTime(e.target.value)} required />}
          </div>
          <div className="ev-row">
            <span>Ends</span>
            <input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} required />
            {!allDay && <input type="time" value={endTime} onChange={(e) => setEndTime(e.target.value)} required />}
          </div>
          {!ev && (
            <label className="ev-row">
              <span>Repeat</span>
              <select value={repeat} onChange={(e) => setRepeat(e.target.value)}>
                <option value="none">Does not repeat</option>
                <option value="daily">Every day</option>
                <option value="weekly">Every week</option>
                <option value="monthly">Every month</option>
                <option value="yearly">Every year</option>
              </select>
            </label>
          )}
          {ev?.recurring && <p className="muted small">This is a repeating event. You'll be asked whether to change only this one or all of them.</p>}
          <input placeholder="Location" value={location} onChange={(e) => setLocation(e.target.value)} />
          <textarea placeholder="Notes" value={notes} onChange={(e) => setNotes(e.target.value)} rows={3} />
          {error && <div className="form-error">{error}</div>}
        </div>
        {asking ? (
          <ScopeChoice
            verb={asking === "save" ? "Change" : "Delete"}
            onPick={(scope) => {
              const a = asking;
              setAsking(null);
              if (!scope) return;
              if (a === "save") void save(scope);
              else void remove(scope);
            }}
          />
        ) : (
          <footer className="cmp-foot">
            <button type="submit" className="btn primary" disabled={busy || (!ev && writable.length === 0)}>{busy ? "Saving…" : ev ? "Save" : "Add event"}</button>
            <span className="grow" />
            {ev && (
              <button
                type="button"
                className="btn ghost small danger"
                disabled={busy}
                onClick={() => (ev.recurring ? setAsking("delete") : confirm(`Delete "${ev.title}"?`) && void remove())}
              >
                Delete
              </button>
            )}
          </footer>
        )}
      </form>
    </div>
  );
}
