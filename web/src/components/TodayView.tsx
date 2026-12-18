import { useCallback, useEffect, useRef, useState } from "react";
import { api, type Background, type CalEvent, type MailGroup, type Today, type TodayMail } from "../api";
import { addDays, fmtTime, isoDate, parseEventTime, sameDay, showsAllDay, startOfDay } from "../lib/dates";
import { accountColour, colourFor, initials, shortTime, splitAccountName } from "../lib/format";
import { IconMail, IconMenu, IconRefresh, IconSparkle } from "./Icons";
import { BriefIcon } from "./BriefIcons";

const GROUPS: Array<{ key: MailGroup; label: string; collapsed?: boolean }> = [
  { key: "needs_reply", label: "Needs reply" },
  { key: "people", label: "People" },
  { key: "bookings", label: "Bookings" },
  { key: "updates", label: "Updates" },
  { key: "other", label: "Not sorted yet" },
  { key: "newsletters", label: "Newsletters", collapsed: true },
  { key: "spam", label: "Likely spam", collapsed: true },
];
const MODEL_LABEL: Record<string, string> = { "claude-opus-5-5": "Opus 5.5", "claude-sonnet-5-5": "Sonnet 5.5", "claude-haiku-5-5": "Haiku 5.5" };
const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;

/** Average perceived brightness (0–1) of an image, from a tiny canvas. null if pixels can't be read. */
function averageLuminance(img: HTMLImageElement): number | null {
  try {
    const c = document.createElement("canvas");
    c.width = 16;
    c.height = 9;
    const ctx = c.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, 16, 9);
    const d = ctx.getImageData(0, 0, 16, 9).data;
    let sum = 0;
    for (let i = 0; i < d.length; i += 4) sum += (0.2126 * d[i]! + 0.7152 * d[i + 1]! + 0.0722 * d[i + 2]!) / 255;
    return sum / (d.length / 4);
  } catch {
    return null; // canvas tainted (no CORS)
  }
}

function greeting(now: Date) {
  const h = now.getHours();
  return h < 5 ? "Good night" : h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
}
const dayLabel = (d: Date, today: Date) =>
  sameDay(d, today) ? "Today" : sameDay(d, addDays(today, 1)) ? "Tomorrow" : d.toLocaleDateString(undefined, { weekday: "long" });

/** Does a mail's mentioned date (YYYY-MM-DD or YYYY-MM-DDTHH:MM) fall on this local day? */
const mentionedOn = (m: TodayMail, d: Date) => !!m.mentionedDate && sameDay(new Date(m.mentionedDate.length === 10 ? `${m.mentionedDate}T12:00:00` : m.mentionedDate), d);
const eventOn = (e: CalEvent, d: Date) => parseEventTime(e.start) < addDays(d, 1) && parseEventTime(e.end) > d;

export function TodayView({ tick, onOpenMessage, onOpenCalendar, onMenu, onOpenSettings }: {
  tick: number;
  onOpenMessage: (id: number) => void;
  onOpenCalendar: () => void;
  onMenu: () => void;
  onOpenSettings: () => void;
}) {
  const [data, setData] = useState<Today | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [briefBusy, setBriefBusy] = useState(false);
  const [open, setOpen] = useState<Partial<Record<MailGroup, boolean>>>({});
  const asked = useRef<string | null>(null);
  const [bg, setBg] = useState<Background | null>(null);
  const [bgLoaded, setBgLoaded] = useState(false);
  const [scrim, setScrim] = useState(0.3); // overlay strength, tuned to the photo's brightness once it loads
  const bgDate = isoDate(new Date());
  const [bgBusy, setBgBusy] = useState(false);
  /** Preload a photo and measure its brightness. Resolves with the overlay strength (null if pixels can't be read). */
  const preload = (url: string) =>
    new Promise<number | null>((resolve) => {
      const img = new Image();
      img.crossOrigin = "anonymous"; // lets us read pixels to measure brightness (Picsum and Unsplash allow CORS)
      img.onload = () => {
        const lum = averageLuminance(img);
        // Dark photo → barely any overlay; bright photo → enough to keep white text readable.
        resolve(lum === null ? null : Math.min(0.55, Math.max(0.05, (lum - 0.2) * 0.9)));
      };
      img.onerror = () => resolve(null);
      img.src = url;
    });
  useEffect(() => {
    let cancelled = false;
    api
      .todayBackground(bgDate)
      .then(({ background }) => {
        if (cancelled || !background) return setBg(null);
        // Preload, then fade in, so the page never flashes a half-loaded photo.
        setBgLoaded(false);
        setBg(background);
        void preload(background.url).then((s) => {
          if (cancelled) return;
          if (s !== null) setScrim(s);
          setBgLoaded(true);
        });
      })
      .catch(() => setBg(null));
    return () => {
      cancelled = true;
    };
  }, [bgDate, tick]);
  /** Another photo: keep the current one up while the next preloads, then swap. */
  const nextPhoto = async () => {
    if (bgBusy) return;
    setBgBusy(true);
    try {
      const { background } = await api.nextBackground(bgDate);
      const s = await preload(background.url);
      if (s !== null) setScrim(s);
      setBg(background);
      setBgLoaded(true);
    } catch {
      /* keep the current photo */
    } finally {
      setBgBusy(false);
    }
  };
  const today = startOfDay(new Date());

  const load = useCallback(async () => {
    try {
      const d = await api.today(startOfDay(new Date()), TZ);
      setData(d);
      rememberShape(d);
      setError(null);
      // Refresh the brief in the background when its inputs changed (once per fingerprint change).
      if (d.briefAvailable && d.briefStale && asked.current !== d.start + (d.brief?.fingerprint ?? "")) {
        asked.current = d.start + (d.brief?.fingerprint ?? "");
        setBriefBusy(true);
        const r = await api.todayBrief(startOfDay(new Date()), TZ).catch(() => null);
        if (r) setData((cur) => (cur ? { ...cur, brief: r.brief, briefStale: false, briefError: r.briefError } : cur));
        setBriefBusy(false);
      }
    } catch {
      setError("Couldn't load Today.");
    }
  }, []);
  useEffect(() => void load(), [load, tick]);

  const regenerate = async () => {
    setBriefBusy(true);
    const r = await api.todayBrief(startOfDay(new Date()), TZ, true).catch(() => null);
    if (r) setData((cur) => (cur ? { ...cur, brief: r.brief, briefError: r.briefError } : cur));
    setBriefBusy(false);
  };

  const days = [0, 1, 2, 3].map((i) => addDays(today, i));
  const [shape] = useState(loadShape); // last load's layout, so the skeleton matches it
  const briefRef = useRef<HTMLDivElement>(null);
  const daysRef = useRef<HTMLDivElement>(null);
  // After real content renders, remember how tall it was so the next load's placeholder holds the same space.
  useEffect(() => {
    if (!data || briefBusy) return;
    const id = requestAnimationFrame(() => rememberHeights(briefRef.current?.offsetHeight, daysRef.current?.offsetHeight));
    return () => cancelAnimationFrame(id);
  }, [data, briefBusy]);
  const unreadTotal = data ? GROUPS.filter((g) => g.key !== "spam").reduce((n, g) => n + data.mail[g.key].length, 0) : 0;
  const todaysEvents = data ? data.events.filter((e) => eventOn(e, today)).length : 0;

  return (
    <section className={`home-screen ${bg ? "has-bg" : ""}`} aria-label="Home">
      {bg && (
        <>
          <div className="today-bg" style={{ backgroundColor: bg.color ?? "#0f172a", ["--scrim" as string]: scrim }} aria-hidden>
            <div className={`today-bg-img ${bgLoaded ? "loaded" : ""}`} style={{ backgroundImage: `url("${bg.url}")` }} />
            <div className="today-bg-scrim" />
          </div>
        </>
      )}
      <div className="today-inner">
        <header className="today-header">
          <button className="icon-btn mobile-only" onClick={onMenu} aria-label="Menu"><IconMenu /></button>
          <div className="grow">
            <h1>{greeting(new Date())}</h1>
            <div className="muted">
              {new Date().toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" })}
              {data && <> · {todaysEvents} event{todaysEvents === 1 ? "" : "s"} today · {unreadTotal} unread</>}
            </div>
          </div>
        </header>

        {error && <div className="banner error">{error}</div>}

        {/* AI brief */}
        <div className="brief card" ref={briefRef} style={!data && shape.briefHeight ? { minHeight: shape.briefHeight } : undefined}>
          <div className="brief-head">
            <IconSparkle size={16} className="ai-icon" />
            <strong className="grow">Brief</strong>
            {data?.briefAvailable && (
              <button className={`icon-btn small ${briefBusy ? "spin" : ""}`} onClick={regenerate} disabled={briefBusy} title="Write a fresh brief" aria-label="Refresh brief">
                <IconRefresh size={15} />
              </button>
            )}
          </div>
          {!data ? (
            shape.brief ? <BriefSkeleton rows={shape.briefRows} /> : <div className="skel skel-line" style={{ width: "62%" }} />
          ) : !data.briefAvailable ? (
            <p className="muted small appear">Turn on AI and add a Claude key to get a short written brief here. <button className="link" onClick={onOpenSettings}>Settings → AI</button></p>
          ) : data.brief ? (
            <div className={`brief-body appear ${briefBusy ? "updating" : ""}`}>
              <p className="brief-headline">{data.brief.headline}</p>
              <ul className="brief-items">
                {(data.brief.items ?? (data.brief.points ?? []).map((text) => ({ icon: "event", text }))).map((it, i) => (
                  <li key={i}>
                    <BriefIcon name={it.icon} />
                    <span>{it.text}</span>
                  </li>
                ))}
              </ul>
              <div className="muted tiny">
                Written {new Date(data.brief.generatedAt).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })} by {MODEL_LABEL[data.brief.model] ?? data.brief.model}
                {briefBusy && " · updating…"}
              </div>
            </div>
          ) : briefBusy ? (
            <BriefSkeleton rows={shape.briefRows} />
          ) : (
            <p className="muted small appear">{data.briefError ? `Couldn't write a brief: ${data.briefError}` : "No brief yet."}</p>
          )}
        </div>

        {/* Next 4 days */}
        <div className="today-section-head">
          <h2>Coming up</h2>
          <button className="link" onClick={onOpenCalendar}>Open calendar</button>
        </div>
        <div className="days" ref={daysRef} style={!data && shape.daysHeight ? { minHeight: shape.daysHeight } : undefined}>
          {days.map((d, i) => {
            const evs = data ? data.events.filter((e) => eventOn(e, d)).sort((a, b) => Number(showsAllDay(b)) - Number(showsAllDay(a)) || a.start.localeCompare(b.start)) : [];
            const mentions = data ? data.mentioned.filter((m) => mentionedOn(m, d)) : [];
            return (
              <div key={d.getTime()} className={`day card ${sameDay(d, today) ? "is-today" : ""}`}>
                <div className="day-head">
                  <span className="day-name">{dayLabel(d, today)}</span>
                  <span className="muted small">{d.toLocaleDateString(undefined, { day: "numeric", month: "short" })}</span>
                </div>
                {!data && Array.from({ length: shape.dayLines[i] ?? 2 }, (_, n) => <div key={n} className="skel skel-line skel-day" style={{ width: `${[82, 58, 70, 64][n % 4]}%` }} />)}
                {data && evs.length === 0 && mentions.length === 0 && <div className="muted small day-empty appear">Nothing planned</div>}
                {evs.map((e) => (
                  <div key={e.id} className="day-ev appear" style={{ ["--ev" as string]: e.colour ?? "#3b82f6" }} title={e.calendar}>
                    <span className="day-ev-time">{showsAllDay(e) ? "All day" : fmtTime(parseEventTime(e.start))}</span>
                    <span className="day-ev-title">{e.title}{e.location && <span className="muted"> · {e.location}</span>}</span>
                  </div>
                ))}
                {mentions.map((m) => (
                  <button key={m.id} className="day-ev mention appear" onClick={() => onOpenMessage(m.id)} title="Mentioned in an email">
                    <span className="day-ev-time"><IconMail size={13} /></span>
                    <span className="day-ev-title">{m.subject}</span>
                  </button>
                ))}
              </div>
            );
          })}
        </div>

        {/* Unopened mail */}
        <div className="today-section-head">
          <h2>Unopened mail</h2>
        </div>
        {!data && <MailSkeleton />}
        {data && unreadTotal === 0 && <div className="card zero appear">Inbox zero. Nothing unread across your accounts.</div>}
        {data &&
          GROUPS.filter((g) => data.mail[g.key].length).map((g) => {
            const list = data.mail[g.key];
            const isOpen = open[g.key] ?? !g.collapsed;
            return (
              <div key={g.key} className={`mail-group card appear ${g.key}`}>
                <button className="mail-group-head" onClick={() => setOpen((o) => ({ ...o, [g.key]: !isOpen }))} aria-expanded={isOpen}>
                  <span className="grow">{g.label}</span>
                  <span className="count subtle">{list.length}</span>
                </button>
                {isOpen &&
                  list.map((m) => (
                    <button key={m.id} className="today-row" onClick={() => onOpenMessage(m.id)}>
                      <span className="avatar small" style={{ background: colourFor(m.from.address) }}>{initials(m.from.name, m.from.address)}</span>
                      <span className="today-row-main">
                        <span className="today-row-top">
                          <strong className="ellipsis">{m.from.name || m.from.address}</strong>
                          <span className="dot" style={{ background: accountColour(m.accountId, m.accountColour) }} title={splitAccountName(m.accountName, "").email || m.accountName} />
                          <span className="grow" />
                          <span className="muted small">{shortTime(m.date)}</span>
                        </span>
                        <span className="ellipsis">{m.subject || "(no subject)"}</span>
                        <span className="muted small ellipsis">{m.summary ?? m.snippet ?? ""}</span>
                      </span>
                    </button>
                  ))}
              </div>
            );
          })}

        {bg && (
          <div className="photo-credit">
            <span>
              Photo by {bg.authorUrl ? <a href={bg.authorUrl} target="_blank" rel="noreferrer">{bg.author}</a> : bg.author} on{" "}
              <a href={bg.photoUrl} target="_blank" rel="noreferrer">Unsplash</a>
            </span>
            <button
              type="button"
              className={`photo-next ${bgBusy ? "busy" : ""}`}
              onClick={() => void nextPhoto()}
              disabled={bgBusy}
              title={bg.provider === "unsplash" ? "Show another photo matching your photo theme" : "Show another random photo"}
            >
              <IconRefresh size={12} /> {bgBusy ? "Loading…" : "New photo"}
            </button>
          </div>
        )}
      </div>
    </section>
  );
}

/** The last load's layout (per browser), so the loading skeleton has the same shape and nothing jumps. */
type Shape = { brief: boolean; briefRows: number; dayLines: number[]; briefHeight?: number; daysHeight?: number };
const SHAPE_KEY = "today.shape";
function loadShape(): Shape {
  try {
    const v = JSON.parse(localStorage.getItem(SHAPE_KEY) ?? "null") as Partial<Shape> | null;
    if (v && Array.isArray(v.dayLines))
      return {
        brief: v.brief !== false,
        briefRows: Math.min(6, Math.max(1, Number(v.briefRows) || 3)),
        dayLines: v.dayLines.map((n) => Math.min(6, Math.max(1, Number(n) || 1))),
        briefHeight: Math.min(800, Number(v.briefHeight) || 0) || undefined,
        daysHeight: Math.min(1200, Number(v.daysHeight) || 0) || undefined,
      };
  } catch {
    /* storage blocked */
  }
  return { brief: true, briefRows: 3, dayLines: [2, 2, 2, 2] };
}
function rememberShape(d: Today) {
  const start = startOfDay(new Date());
  const shape: Shape = {
    brief: d.briefAvailable,
    briefRows: d.brief?.items?.length ?? d.brief?.points?.length ?? 3,
    dayLines: [0, 1, 2, 3].map((i) => {
      const day = addDays(start, i);
      return Math.max(1, d.events.filter((e) => eventOn(e, day)).length + d.mentioned.filter((m) => mentionedOn(m, day)).length);
    }),
  };
  try {
    const prev = JSON.parse(localStorage.getItem(SHAPE_KEY) ?? "{}") as Partial<Shape>;
    localStorage.setItem(SHAPE_KEY, JSON.stringify({ ...prev, ...shape }));
  } catch {
    /* storage blocked */
  }
}
function rememberHeights(briefHeight?: number, daysHeight?: number) {
  try {
    const prev = JSON.parse(localStorage.getItem(SHAPE_KEY) ?? "{}") as Partial<Shape>;
    localStorage.setItem(SHAPE_KEY, JSON.stringify({ ...prev, briefHeight, daysHeight }));
  } catch {
    /* storage blocked */
  }
}

/** Placeholder shaped like a brief: a headline, three icon rows and the footer line. */
function BriefSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div className="brief-skel" aria-hidden="true">
      <div className="skel skel-title" style={{ width: "58%" }} />
      {Array.from({ length: rows }, (_, n) => (
        <div key={n} className="brief-skel-row">
          <div className="skel skel-icon" />
          <div className="skel skel-line" style={{ width: `${[66, 48, 57, 61, 44, 53][n % 6]}%` }} />
        </div>
      ))}
      <div className="skel skel-tiny" style={{ width: "18%" }} />
    </div>
  );
}

/** Placeholder shaped like a mail group with two rows. */
function MailSkeleton() {
  return (
    <div className="mail-group card" aria-hidden="true">
      <div className="mail-group-head"><div className="skel skel-line" style={{ width: 96 }} /></div>
      {["72%", "54%"].map((w) => (
        <div key={w} className="today-row skel-row">
          <div className="skel skel-avatar" />
          <div className="today-row-main">
            <div className="skel skel-line" style={{ width: "28%" }} />
            <div className="skel skel-line" style={{ width: w }} />
          </div>
        </div>
      ))}
    </div>
  );
}
