import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api, type AccountTree, type CalEvent, type Calendar } from "../api";
import { addDays, DAY_MS, fmtTime, isoDate, minutesIntoDay, parseEventTime, sameDay, startOfDay, startOfMonth, startOfWeek, showsAllDay } from "../lib/dates";
import { IconChevron, IconClose, IconMenu, IconPlus, IconRefresh, IconSidebar } from "./Icons";
import { EventEditor, inviteeStatus, type EditorTarget } from "./EventEditor";

type Mode = "day" | "week" | "month";

function groupBy<T>(items: T[], key: (t: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const it of items) m.set(key(it), [...(m.get(key(it)) ?? []), it]);
  return m;
}
const HOUR_PX = 52;
const DEFAULT_COLOUR = "#3b82f6";

function useNow(intervalMs = 30_000) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs]);
  return now;
}

function rangeFor(mode: Mode, anchor: Date): { start: Date; end: Date; days: Date[] } {
  if (mode === "day") {
    const s = startOfDay(anchor);
    return { start: s, end: addDays(s, 1), days: [s] };
  }
  if (mode === "week") {
    const s = startOfWeek(anchor);
    return { start: s, end: addDays(s, 7), days: Array.from({ length: 7 }, (_, i) => addDays(s, i)) };
  }
  const s = startOfWeek(startOfMonth(anchor));
  return { start: s, end: addDays(s, 42), days: Array.from({ length: 42 }, (_, i) => addDays(s, i)) };
}

/** Timed events for one day, clipped to the day, laid out in side-by-side columns where they overlap. */
function layoutDay(day: Date, events: CalEvent[]) {
  const dayStart = day.getTime();
  const dayEnd = dayStart + DAY_MS;
  const items = events
    .filter((e) => !showsAllDay(e))
    .map((e) => ({ e, s: Math.max(parseEventTime(e.start).getTime(), dayStart), en: Math.min(parseEventTime(e.end).getTime(), dayEnd) }))
    .filter((x) => x.en > dayStart && x.s < dayEnd)
    .map((x) => ({ ...x, en: Math.max(x.en, x.s + 15 * 60_000) })) // min 15 minutes tall
    .sort((a, b) => a.s - b.s || b.en - a.en);
  const out: Array<{ e: CalEvent; top: number; height: number; left: number; width: number }> = [];
  let cluster: typeof items = [];
  let clusterEnd = 0;
  const flush = () => {
    const cols: number[] = [];
    const placed = cluster.map((x) => {
      let col = cols.findIndex((end) => end <= x.s);
      if (col === -1) col = cols.push(0) - 1;
      cols[col] = x.en;
      return { x, col };
    });
    for (const { x, col } of placed) {
      out.push({
        e: x.e,
        top: ((x.s - dayStart) / 60_000) * (HOUR_PX / 60),
        height: Math.max(((x.en - x.s) / 60_000) * (HOUR_PX / 60) - 2, 14),
        left: col / cols.length,
        width: 1 / cols.length,
      });
    }
    cluster = [];
  };
  for (const x of items) {
    if (cluster.length && x.s >= clusterEnd) flush();
    cluster.push(x);
    clusterEnd = Math.max(clusterEnd, x.en);
  }
  if (cluster.length) flush();
  return out;
}

const onDay = (e: CalEvent, day: Date) => {
  const s = parseEventTime(e.start).getTime();
  const en = parseEventTime(e.end).getTime();
  return s < day.getTime() + DAY_MS && en > day.getTime();
};

function eventTimeLabel(e: CalEvent) {
  const s = parseEventTime(e.start);
  const en = parseEventTime(e.end);
  if (e.allDay) {
    const last = addDays(en, -1);
    const f = (d: Date) => d.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
    return sameDay(s, last) ? `${f(s)} · all day` : `${f(s)} – ${f(last)}`;
  }
  const day = s.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
  return sameDay(s, en) ? `${day} · ${fmtTime(s)} – ${fmtTime(en)}` : `${day} ${fmtTime(s)} – ${en.toLocaleDateString(undefined, { day: "numeric", month: "short" })} ${fmtTime(en)}`;
}

/** Show this event: jump to its day and open it (from the Cmd+K palette). `n` makes a repeat request distinct. */
export type CalendarFocus = { event: CalEvent; n: number };

export function CalendarView({ accounts, tick, focus, onOpenSettings, onMenu }: { accounts: AccountTree[]; tick: number; focus?: CalendarFocus | null; onOpenSettings: () => void; onMenu?: () => void }) {
  const isPhone = typeof matchMedia !== "undefined" && matchMedia("(max-width: 680px)").matches;
  const [mode, setMode] = useState<Mode>(() => (isPhone ? "day" : "week"));
  const [anchor, setAnchor] = useState(() => startOfDay(new Date()));
  const [events, setEvents] = useState<CalEvent[]>([]);
  const [calendars, setCalendars] = useState<Calendar[]>([]);
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState<CalEvent | null>(null);
  const [editor, setEditor] = useState<EditorTarget | null>(null);
  useEffect(() => {
    if (!focus) return;
    setAnchor(startOfDay(parseEventTime(focus.event.start)));
    setSelected(focus.event);
  }, [focus]);
  const newAt = (start: Date, allDay = false) => {
    const s = new Date(start);
    if (!allDay) s.setMinutes(Math.floor(s.getMinutes() / 30) * 30, 0, 0);
    setEditor({ mode: "new", start: s, end: allDay ? addDays(startOfDay(s), 1) : new Date(s.getTime() + 3600_000), allDay });
  };
  const [panel, setPanel] = useState(!isPhone);
  const now = useNow();
  const { start, end, days } = useMemo(() => rangeFor(mode, anchor), [mode, anchor]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [ev, cals] = await Promise.all([api.calEvents(start, end), api.calendars()]);
      setEvents(ev);
      setCalendars(cals);
    } catch {
      /* keep what we have */
    } finally {
      setLoading(false);
    }
  }, [start, end]);
  useEffect(() => void load(), [load, tick]);

  const step = (dir: 1 | -1) =>
    setAnchor((a) => (mode === "day" ? addDays(a, dir) : mode === "week" ? addDays(a, 7 * dir) : new Date(a.getFullYear(), a.getMonth() + dir, 1)));

  const refresh = async () => {
    setLoading(true);
    await api.syncCalendars().catch(() => {});
    await load();
  };

  const toggleCalendar = async (c: Calendar) => {
    setCalendars((cs) => cs.map((x) => (x.id === c.id ? { ...x, visible: !c.visible } : x)));
    await api.setCalendar(c.id, { visible: !c.visible });
    void load();
  };

  const title =
    mode === "day"
      ? anchor.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" })
      : (mode === "week" ? days[3]! : anchor).toLocaleDateString(undefined, { month: "long", year: "numeric" });

  return (
    <div className={`cal ${panel ? "with-panel" : ""}`}>
      <section className="cal-main">
        <header className="cal-header">
          {onMenu && <button className="icon-btn mobile-only" onClick={onMenu} aria-label="Menu"><IconMenu /></button>}
          <h1 className="cal-title">{title}</h1>
          <div className="grow" />
          <div className="cal-nav">
            <button className="icon-btn" onClick={() => step(-1)} aria-label="Previous"><IconChevron className="flip" /></button>
            <button className="btn small" onClick={() => setAnchor(startOfDay(new Date()))}>Today</button>
            <button className="icon-btn" onClick={() => step(1)} aria-label="Next"><IconChevron /></button>
          </div>
          <div className="seg small">
            {(["day", "week", "month"] as Mode[]).map((m) => (
              <button key={m} className={mode === m ? "on" : ""} onClick={() => setMode(m)}>{m[0]!.toUpperCase() + m.slice(1)}</button>
            ))}
          </div>
          <button className="btn small primary new-ev" onClick={() => { const n = new Date(); const base = sameDay(anchor, n) ? n : new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate(), 9); if (sameDay(anchor, n)) base.setHours(n.getHours() + 1, 0, 0, 0); newAt(base); }} title="New event">
            <IconPlus size={15} /> <span className="new-ev-label">New event</span>
          </button>
          <button className={`icon-btn ${loading ? "spin" : ""}`} onClick={refresh} aria-label="Refresh" title="Sync calendars"><IconRefresh /></button>
          <button className="icon-btn" onClick={() => setPanel(!panel)} aria-label="Toggle side panel" title="Side panel"><IconSidebar /></button>
        </header>

        {calendars.length === 0 && !loading ? (
          <div className="cal-empty">
            <p>No calendars yet.</p>
            <button className="btn primary" onClick={onOpenSettings}>Add a Nextcloud calendar</button>
          </div>
        ) : mode === "month" ? (
          <MonthGrid days={days} anchor={anchor} events={events} now={now} onPick={setSelected} onDay={(d) => { setAnchor(d); setMode("day"); }} />
        ) : (
          <TimeGrid days={days} events={events} now={now} onPick={setSelected} onEmpty={(d) => newAt(d)} />
        )}
      </section>

      {panel && (
        <aside className="cal-panel">
          <MiniMonth anchor={anchor} now={now} selectedDays={days} mode={mode} onPick={(d) => setAnchor(d)} />
          <div className="sidebar-section">Calendars</div>
          {[...groupBy(calendars, (c) => c.accountName)].map(([account, cals]) => (
            <div key={account} className="cal-group">
              <div className="cal-group-name ellipsis" title={account}>{account}</div>
              {cals.map((c) => (
                <label key={c.id} className="cal-toggle">
                  <input type="checkbox" checked={c.visible} onChange={() => toggleCalendar(c)} />
                  <span className="cal-swatch" style={{ background: c.visible ? (c.colour ?? DEFAULT_COLOUR) : "transparent", borderColor: c.colour ?? DEFAULT_COLOUR }} />
                  <span className="ellipsis">{c.name}</span>
                </label>
              ))}
            </div>
          ))}
          <button className="btn ghost small cal-manage" onClick={onOpenSettings}>Manage calendars…</button>
        </aside>
      )}

      {selected && (
        <EventDetail
          e={selected}
          writable={calendars.find((c) => c.id === selected.calendarId)?.writable ?? false}
          onClose={() => setSelected(null)}
          onEdit={() => { setEditor({ mode: "edit", event: selected }); setSelected(null); }}
        />
      )}
      {editor && (
        <EventEditor
          target={editor}
          calendars={calendars}
          accounts={accounts}
          onClose={() => setEditor(null)}
          onDone={() => { setEditor(null); void load(); }}
        />
      )}
    </div>
  );
}

function TimeGrid({ days, events, now, onPick, onEmpty }: { days: Date[]; events: CalEvent[]; now: Date; onPick: (e: CalEvent) => void; onEmpty: (start: Date) => void }) {
  const scroller = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    // Start the view around 7:00 (or an hour before now, if today is shown).
    const showsToday = days.some((d) => sameDay(d, now));
    const hour = showsToday ? Math.max(0, Math.min(now.getHours() - 1, 7)) : 7;
    if (scroller.current) scroller.current.scrollTop = Math.max(0, hour * HOUR_PX - 12);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [days.length, days[0]?.getTime()]);
  const allDay = days.map((d) => events.filter((e) => showsAllDay(e) && onDay(e, d)));
  const hasAllDay = allDay.some((x) => x.length);

  return (
    <div className="tg" style={{ ["--cols" as string]: days.length }}>
      <div className="tg-head">
        <div className="tg-gutter" />
        {days.map((d) => {
          const today = sameDay(d, now);
          return (
            <div key={d.getTime()} className={`tg-dayname ${today ? "today" : ""} ${[0, 6].includes(d.getDay()) ? "weekend" : ""}`}>
              <span>{d.toLocaleDateString(undefined, { weekday: "short" })}</span> <span className="num">{d.getDate()}</span>
            </div>
          );
        })}
      </div>
      <div className={`tg-allday ${hasAllDay ? "" : "no-events"}`}>
        <div className="tg-gutter small muted">all-day</div>
        {allDay.map((list, i) => (
          <div key={i} className="tg-allday-cell">
            {list.map((e) => (
              <button key={e.id} className="ev-chip" style={{ ["--ev" as string]: e.colour ?? DEFAULT_COLOUR }} onClick={() => onPick(e)} title={e.title}>{e.title}</button>
            ))}
          </div>
        ))}
      </div>
      <div className="tg-scroll" ref={scroller}>
        <div className="tg-body" style={{ height: 24 * HOUR_PX }}>
          <div className="tg-gutter">
            {Array.from({ length: 24 }, (_, h) => (
              <div key={h} className="tg-hour-label" style={{ top: h * HOUR_PX }}>{h === 0 ? "" : `${String(h).padStart(2, "0")}:00`}</div>
            ))}
          </div>
          {days.map((d) => {
            const today = sameDay(d, now);
            return (
              <div
                key={d.getTime()}
                className={`tg-col ${today ? "today" : ""} ${[0, 6].includes(d.getDay()) ? "weekend" : ""}`}
                onClick={(e) => {
                  if (e.target !== e.currentTarget && !(e.target as HTMLElement).classList.contains("tg-hour")) return;
                  const y = e.clientY - e.currentTarget.getBoundingClientRect().top;
                  const mins = Math.max(0, Math.min(24 * 60 - 30, Math.round(((y / HOUR_PX) * 60) / 30) * 30));
                  onEmpty(new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, mins));
                }}
                title="Click to add an event"
              >
                {Array.from({ length: 24 }, (_, h) => <div key={h} className="tg-hour" style={{ top: h * HOUR_PX }} />)}
                {layoutDay(d, events).map(({ e, top, height, left, width }) => (
                  <button
                    key={e.id}
                    className={`ev ${height < 34 ? "short" : ""}`}
                    style={{ top, height, left: `calc(${left * 100}% + 2px)`, width: `calc(${width * 100}% - 4px)`, ["--ev" as string]: e.colour ?? DEFAULT_COLOUR }}
                    onClick={() => onPick(e)}
                    title={`${e.title} · ${eventTimeLabel(e)}`}
                  >
                    <span className="ev-title">{e.title}</span>
                    <span className="ev-time">{fmtTime(parseEventTime(e.start))}</span>
                  </button>
                ))}
                {today && (
                  <div className="now-line" style={{ top: minutesIntoDay(now) * (HOUR_PX / 60) }}>
                    <span className="now-dot" />
                  </div>
                )}
              </div>
            );
          })}
          {days.some((d) => sameDay(d, now)) && (
            <div className="now-label" style={{ top: minutesIntoDay(now) * (HOUR_PX / 60) }}>{fmtTime(now)}</div>
          )}
        </div>
      </div>
    </div>
  );
}

function MonthGrid({ days, anchor, events, now, onPick, onDay: openDay }: { days: Date[]; anchor: Date; events: CalEvent[]; now: Date; onPick: (e: CalEvent) => void; onDay: (d: Date) => void }) {
  return (
    <div className="mg">
      {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((n) => <div key={n} className="mg-dow">{n}</div>)}
      {days.map((d) => {
        const list = events.filter((e) => onDay(e, d));
        const other = d.getMonth() !== anchor.getMonth();
        return (
          <div key={d.getTime()} className={`mg-cell ${other ? "other" : ""} ${sameDay(d, now) ? "today" : ""}`}>
            <button className="mg-num" onClick={() => openDay(d)}>{d.getDate()}</button>
            {list.slice(0, 3).map((e) => (
              <button key={e.id} className={`mg-ev ${showsAllDay(e) ? "allday" : ""}`} style={{ ["--ev" as string]: e.colour ?? DEFAULT_COLOUR }} onClick={() => onPick(e)} title={e.title}>
                {!showsAllDay(e) && <span className="mg-time">{fmtTime(parseEventTime(e.start))}</span>} {e.title}
              </button>
            ))}
            {list.length > 3 && <button className="mg-more" onClick={() => openDay(d)}>+{list.length - 3} more</button>}
          </div>
        );
      })}
    </div>
  );
}

function MiniMonth({ anchor, now, selectedDays, mode, onPick }: { anchor: Date; now: Date; selectedDays: Date[]; mode: Mode; onPick: (d: Date) => void }) {
  const [month, setMonth] = useState(() => startOfMonth(anchor));
  useEffect(() => setMonth(startOfMonth(anchor)), [anchor]);
  const first = startOfWeek(month);
  const cells = Array.from({ length: 42 }, (_, i) => addDays(first, i));
  const inRange = (d: Date) => mode !== "month" && selectedDays.some((s) => sameDay(s, d));
  return (
    <div className="mini">
      <div className="mini-head">
        <strong>{month.toLocaleDateString(undefined, { month: "long", year: "numeric" })}</strong>
        <div className="grow" />
        <button className="icon-btn small" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))} aria-label="Previous month"><IconChevron size={14} className="flip" /></button>
        <button className="icon-btn small" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))} aria-label="Next month"><IconChevron size={14} /></button>
      </div>
      <div className="mini-grid">
        {["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"].map((n) => <span key={n} className="mini-dow">{n}</span>)}
        {cells.map((d) => (
          <button
            key={isoDate(d)}
            className={`mini-day ${d.getMonth() !== month.getMonth() ? "other" : ""} ${inRange(d) ? "range" : ""} ${sameDay(d, now) ? "today" : ""}`}
            onClick={() => onPick(d)}
          >
            {d.getDate()}
          </button>
        ))}
      </div>
    </div>
  );
}

function EventDetail({ e, writable, onClose, onEdit }: { e: CalEvent; writable: boolean; onClose: () => void; onEdit: () => void }) {
  useEffect(() => {
    const on = (k: KeyboardEvent) => k.key === "Escape" && onClose();
    addEventListener("keydown", on);
    return () => removeEventListener("keydown", on);
  }, [onClose]);
  return (
    <div className="modal-backdrop light" onClick={onClose}>
      <div className="ev-detail" role="dialog" aria-label={e.title} onClick={(x) => x.stopPropagation()}>
        <button className="icon-btn modal-close" onClick={onClose} aria-label="Close"><IconClose /></button>
        <div className="ev-detail-title"><span className="cal-swatch" style={{ background: e.colour ?? DEFAULT_COLOUR, borderColor: e.colour ?? DEFAULT_COLOUR }} />{e.title}</div>
        <div className="muted">{eventTimeLabel(e)}</div>
        {e.location && <div><span className="muted small">Where</span><br />{e.location}</div>}
        <div><span className="muted small">Calendar</span><br />{e.calendar}</div>
        {e.attendees.length > 0 && (
          <div>
            <span className="muted small">Invitees</span>
            <ul className="ev-invitees">
              {e.attendees.map((a) => <li key={a.email}><span className="grow ellipsis" title={a.email}>{a.name ?? a.email}</span><span className="muted small">{inviteeStatus(a)}</span></li>)}
            </ul>
          </div>
        )}
        {e.description && <div className="ev-desc">{e.description}</div>}
        {writable ? (
          <div className="btn-row"><button className="btn primary small" onClick={onEdit}>Edit</button>{e.recurring && <span className="muted small">Repeating event</span>}</div>
        ) : (
          <p className="muted small">This calendar is read-only.</p>
        )}
      </div>
    </div>
  );
}
