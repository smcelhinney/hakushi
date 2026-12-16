import { useCallback, useEffect, useRef, useState } from "react";
import { api, type Background, type CalEvent, type MailGroup, type Today, type TodayMail } from "../api";
import { addDays, fmtTime, isoDate, parseEventTime, sameDay, startOfDay } from "../lib/dates";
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
  useEffect(() => {
    let cancelled = false;
    api
      .todayBackground(bgDate)
      .then(({ background }) => {
        if (cancelled || !background) return setBg(null);
        // Preload, then fade in, so the page never flashes a half-loaded photo.
        const img = new Image();
        img.crossOrigin = "anonymous"; // lets us read pixels to measure brightness (Picsum and Unsplash allow CORS)
        img.onload = () => {
          if (cancelled) return;
          const lum = averageLuminance(img);
          // Dark photo → barely any overlay; bright photo → enough to keep white text readable.
          if (lum !== null) setScrim(Math.min(0.55, Math.max(0.05, (lum - 0.2) * 0.9)));
          setBgLoaded(true);
        };
        img.onerror = () => !cancelled && setBgLoaded(true);
        img.src = background.url;
        setBgLoaded(false);
        setBg(background);
      })
      .catch(() => setBg(null));
    return () => {
      cancelled = true;
    };
  }, [bgDate, tick]);
  const today = startOfDay(new Date());

  const load = useCallback(async () => {
    try {
      const d = await api.today(startOfDay(new Date()), TZ);
      setData(d);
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
        <div className="brief card">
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
            <div className="shimmer" />
          ) : !data.briefAvailable ? (
            <p className="muted small">Turn on AI and add a Claude key to get a short written brief here. <button className="link" onClick={onOpenSettings}>Settings → AI</button></p>
          ) : data.brief ? (
            <div className={briefBusy ? "brief-body updating" : "brief-body"}>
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
            <div className="shimmer" />
          ) : (
            <p className="muted small">{data.briefError ? `Couldn't write a brief: ${data.briefError}` : "No brief yet."}</p>
          )}
        </div>

        {/* Next 4 days */}
        <div className="today-section-head">
          <h2>Coming up</h2>
          <button className="link" onClick={onOpenCalendar}>Open calendar</button>
        </div>
        <div className="days">
          {days.map((d) => {
            const evs = data ? data.events.filter((e) => eventOn(e, d)).sort((a, b) => Number(b.allDay) - Number(a.allDay) || a.start.localeCompare(b.start)) : [];
            const mentions = data ? data.mentioned.filter((m) => mentionedOn(m, d)) : [];
            return (
              <div key={d.getTime()} className={`day card ${sameDay(d, today) ? "is-today" : ""}`}>
                <div className="day-head">
                  <span className="day-name">{dayLabel(d, today)}</span>
                  <span className="muted small">{d.toLocaleDateString(undefined, { day: "numeric", month: "short" })}</span>
                </div>
                {evs.length === 0 && mentions.length === 0 && <div className="muted small day-empty">Nothing planned</div>}
                {evs.map((e) => (
                  <div key={e.id} className="day-ev" style={{ ["--ev" as string]: e.colour ?? "#3b82f6" }} title={e.calendar}>
                    <span className="day-ev-time">{e.allDay ? "All day" : fmtTime(parseEventTime(e.start))}</span>
                    <span className="day-ev-title">{e.title}{e.location && <span className="muted"> · {e.location}</span>}</span>
                  </div>
                ))}
                {mentions.map((m) => (
                  <button key={m.id} className="day-ev mention" onClick={() => onOpenMessage(m.id)} title="Mentioned in an email">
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
        {data && unreadTotal === 0 && <div className="card zero">Inbox zero. Nothing unread across your accounts.</div>}
        {data &&
          GROUPS.filter((g) => data.mail[g.key].length).map((g) => {
            const list = data.mail[g.key];
            const isOpen = open[g.key] ?? !g.collapsed;
            return (
              <div key={g.key} className={`mail-group card ${g.key}`}>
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
            Photo by {bg.authorUrl ? <a href={bg.authorUrl} target="_blank" rel="noreferrer">{bg.author}</a> : bg.author} on{" "}
            <a href={bg.photoUrl} target="_blank" rel="noreferrer">Unsplash</a>
          </div>
        )}
      </div>
    </section>
  );
}
