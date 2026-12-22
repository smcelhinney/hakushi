import { useEffect, useState } from "react";
import { api, ApiError, type AccountTree, type CalEvent, type Calendar, type Invitee } from "../api";
import { addDays, isoDate, parseEventTime } from "../lib/dates";
import { RecipientInput, splitList } from "./Composer";
import { IconClose } from "./Icons";

export type EditorTarget =
  | { mode: "new"; start: Date; end: Date; allDay: boolean }
  | { mode: "edit"; event: CalEvent };

const hhmm = (d: Date) => `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
const LAST_CAL = "ui.lastCalendar";
const LAST_INVITE_FROM = "ui.lastInviteFrom";
const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;
const remember = (key: string, v: number) => {
  try {
    localStorage.setItem(key, String(v));
  } catch {
    /* ignore */
  }
};
/** "Name <a@b.c>" or "a@b.c" → "a@b.c" */
const bareAddress = (s: string) => (/<([^>]+)>/.exec(s)?.[1] ?? s).trim().toLowerCase();

export function inviteeStatus(a: Invitee): string {
  if (a.status === "accepted") return "Accepted";
  if (a.status === "declined") return "Declined";
  if (a.status === "tentative") return "Maybe";
  if (a.invitedAt) return `Invited ${new Date(a.invitedAt).toLocaleDateString(undefined, { day: "numeric", month: "short" })}`;
  return a.byServer ? "Invited" : "Not emailed yet";
}

/** Asks "this event or all events?" for recurring events; resolves null if cancelled. */
function ScopeChoice({ verb, note, onPick }: { verb: string; note?: string; onPick: (s: "this" | "all" | null) => void }) {
  return (
    <div className="scope-choice" role="dialog" aria-label={`${verb} recurring event`}>
      <p><strong>{verb} a repeating event</strong>{note && <><br /><span className="muted small">{note}</span></>}</p>
      <div className="btn-row">
        <button type="button" className="btn" onClick={() => onPick("this")}>Only this event</button>
        <button type="button" className="btn" onClick={() => onPick("all")}>All events</button>
        <button type="button" className="btn ghost small" onClick={() => onPick(null)}>Cancel</button>
      </div>
    </div>
  );
}

export function EventEditor({ target, calendars, accounts, onDone, onClose: close }: { target: EditorTarget; calendars: Calendar[]; accounts: AccountTree[]; onDone: () => void; onClose: () => void }) {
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

  // ---------- invitees ----------
  const [invitees, setInvitees] = useState<Invitee[]>(ev?.attendees ?? []);
  const [adding, setAdding] = useState("");
  const [inviteFrom, setInviteFrom] = useState<number>(() => accounts.find((a) => a.id === Number(localStorage.getItem(LAST_INVITE_FROM)))?.id ?? accounts[0]?.id ?? 0);
  const [notify, setNotify] = useState(true);
  const [resending, setResending] = useState<string | null>(null); // address, or "all"
  const [resent, setResent] = useState<string | null>(null);
  /** The event is saved, but emailing these people failed. */
  const [unsent, setUnsent] = useState<{ objectId: number; to: string[] } | null>(null);
  const organizer = ev?.organizer ?? null;
  const canInvite = !organizer || accounts.some((a) => a.email.toLowerCase() === organizer.email);
  const added = splitList(adding);
  const removed = (ev?.attendees ?? []).filter((a) => !invitees.some((x) => x.email === a.email));
  const peopleChanged = added.length > 0 || removed.length > 0;
  const detailsChanged =
    !!ev &&
    (title.trim() !== ev.title || location.trim() !== (ev.location ?? "") || notes.trim() !== (ev.description ?? "").trim() || allDay !== ev.allDay ||
      startDate !== isoDate(initStart) || endDate !== isoDate(initEnd) || (!allDay && (startTime !== hhmm(initStart) || endTime !== hhmm(initEnd))));
  // Who hears about it on save: new people, and after a change the ones we invited before (the calendar server tells its own).
  const recipients = canInvite
    ? [...new Set([...added.map(bareAddress), ...(detailsChanged ? invitees.filter((a) => !a.byServer && a.invitedAt).map((a) => a.email) : [])])]
    : [];
  const notTold = "People you've invited won't be told.";
  const wouldNotTell = (ev?.attendees ?? []).some((a) => !a.byServer && a.invitedAt);
  const onClose = () => (unsent || resent ? onDone() : close());

  /** Email the saved event. Returns an error message, or null when everyone was reached. */
  const invite = async (objectId: number, to: string[]): Promise<string | null> => {
    try {
      const r = await api.sendInvites(objectId, to, TZ);
      const reached = new Set(r.accepted.map((a) => a.toLowerCase()));
      setInvitees((list) => list.map((a) => (reached.has(a.email) ? { ...a, invitedAt: r.sentAt } : a)));
      return r.rejected.length ? `The mail server refused ${r.rejected.join(", ")}.` : null;
    } catch (e) {
      return e instanceof ApiError ? e.message : "Something went wrong.";
    }
  };
  const resend = async (key: string, to: string[]) => {
    if (!ev) return;
    setResending(key);
    setError(null);
    const problem = await invite(ev.objectId, to);
    setResending(null);
    if (problem) setError(problem);
    else setResent(key);
  };

  useEffect(() => {
    const on = (k: KeyboardEvent) => k.key === "Escape" && onClose();
    addEventListener("keydown", on);
    return () => removeEventListener("keydown", on);
  });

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
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Something went wrong.");
    } finally {
      setBusy(false);
    }
  };
  const save = (scope: "this" | "all" = "all") => {
    const problem = valid();
    if (problem) return setError(problem);
    if (peopleChanged && scope === "this") return setError("Invitees belong to the whole series. Choose \u201cAll events\u201d to change them.");
    const t = times();
    const people = peopleChanged ? { attendees: [...invitees.map((a) => a.email), ...added], ...(organizer ? {} : { inviteFrom }) } : {};
    const send = async (objectId: number) => {
      if (!notify || !recipients.length) return onDone();
      const problem = await invite(objectId, recipients);
      if (!problem) return onDone();
      setUnsent({ objectId, to: recipients });
      setError(`The event is saved, but the invitation wasn't sent. ${problem}`);
    };
    if (added.length) remember(LAST_INVITE_FROM, inviteFrom);
    const fields = { title: title.trim(), start: t.start, end: t.end, allDay, location: location.trim() || null, description: notes.trim() || null, ...people };
    if (!ev) {
      remember(LAST_CAL, calendarId);
      return run(async () => send((await api.createEvent({ ...fields, calendarId, repeat })).objectId));
    }
    return run(async () => {
      await api.updateEvent(ev.objectId, { ...fields, scope, recurrenceId: ev.recurrenceId });
      await send(ev.objectId);
    });
  };
  const remove = (scope: "this" | "all" = "all") => ev && run(async () => {
    await api.deleteEvent(ev.objectId, scope, ev.recurrenceId);
    onDone();
  });
  const retry = () => unsent && run(async () => {
    const problem = await invite(unsent.objectId, unsent.to);
    if (problem) setError(`The event is saved, but the invitation wasn't sent. ${problem}`);
    else onDone();
  });

  const cal = calendars.find((c) => c.id === calendarId);
  return (
    <div className="modal-backdrop light" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form
        className="ev-editor"
        role="dialog"
        aria-label={ev ? "Edit event" : "New event"}
        onSubmit={(e) => {
          e.preventDefault();
          if (unsent) void retry();
          else if (ev?.recurring) setAsking("save");
          else void save();
        }}
      >
        <header className="cmp-head">
          <strong className="grow">{ev ? "Edit event" : "New event"}</strong>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close"><IconClose /></button>
        </header>
        {/* Saved but not sent: only sending again or closing is left, so edits can't get lost. */}
        <div className="ev-form" inert={!!unsent}>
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
          {(invitees.length > 0 || (canInvite && accounts.length > 0)) && (
            <fieldset
              className="ev-people"
              // Enter after typing an address must not save the event and email people.
              onKeyDown={(e) => e.key === "Enter" && e.target instanceof HTMLInputElement && e.preventDefault()}
            >
              <legend>Invitees</legend>
              {!canInvite && <p className="muted small">Organised by {organizer!.name ?? organizer!.email}. Only they can change who's invited.</p>}
              {invitees.length > 0 && (
                <ul className="ev-invitees">
                  {invitees.map((a) => (
                    <li key={a.email}>
                      <span className="grow ellipsis" title={a.email}>{a.name ?? a.email}</span>
                      <span className="muted small">{resent === a.email || resent === "all" ? "Sent" : inviteeStatus(a)}</span>
                      {canInvite && (
                        <>
                          <button type="button" className="btn ghost small" disabled={!!resending || detailsChanged || peopleChanged} title={detailsChanged || peopleChanged ? "Save your changes first" : `Email the invitation to ${a.email}`} onClick={() => void resend(a.email, [a.email])}>
                            {resending === a.email ? "Sending…" : a.invitedAt || a.byServer ? "Resend" : "Send"}
                          </button>
                          <button type="button" className="icon-btn" aria-label={`Remove ${a.email}`} title="Remove" onClick={() => setInvitees(invitees.filter((x) => x.email !== a.email))}><IconClose size={14} /></button>
                        </>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              {canInvite && invitees.length > 1 && !detailsChanged && !peopleChanged && (
                <button type="button" className="link small" disabled={!!resending} onClick={() => void resend("all", invitees.map((a) => a.email))}>{resending === "all" ? "Sending…" : "Resend to everyone"}</button>
              )}
              {removed.some((a) => !a.byServer && a.invitedAt) && <p className="muted small">People you remove won't be told.</p>}
              {canInvite && <RecipientInput label="Add" placeholder="Name or email address" value={adding} onChange={setAdding} />}
              {added.length > 0 && !organizer && accounts.length > 1 && (
                <label className="ev-row">
                  <span>From</span>
                  <select value={inviteFrom} onChange={(e) => setInviteFrom(Number(e.target.value))}>
                    {accounts.map((a) => <option key={a.id} value={a.id}>{a.email}</option>)}
                  </select>
                </label>
              )}
              {recipients.length > 0 && (
                <label className="ev-notify">
                  <input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} />
                  <span>{added.length ? "Email the invitation" : "Email the change"} to {recipients.length === 1 ? recipients[0] : `${recipients.length} people`}. It includes the location and notes.</span>
                </label>
              )}
            </fieldset>
          )}
          {error && <div className="form-error">{error}</div>}
        </div>
        {asking ? (
          <ScopeChoice
            verb={asking === "save" ? "Change" : "Delete"}
            note={asking === "delete" && wouldNotTell ? notTold : undefined}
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
            <button type="submit" className="btn primary" disabled={busy || (!ev && writable.length === 0)}>{unsent ? (busy ? "Sending…" : "Try sending again") : busy ? "Saving…" : `${ev ? "Save" : "Add event"}${notify && recipients.length ? " and send" : ""}`}</button>
            <span className="grow" />
            {ev && !unsent && (
              <button
                type="button"
                className="btn ghost small danger"
                disabled={busy}
                onClick={() => (ev.recurring ? setAsking("delete") : confirm(`Delete "${ev.title}"?${wouldNotTell ? ` ${notTold}` : ""}`) && void remove())}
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
