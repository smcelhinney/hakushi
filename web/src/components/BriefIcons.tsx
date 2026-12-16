import type { ReactNode } from "react";

/** Line icons for brief items (24×24, stroke = currentColor). Names match BRIEF_ICONS on the server. */
const PATHS: Record<string, ReactNode> = {
  birthday: (<><path d="M4 21h16M5 21v-7a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v7" /><path d="M5 16c1.5 1 3 1 4.5 0s3-1 4.5 0 3 1 4.5 0" /><path d="M12 12V8M12 4.5c.8.8.8 1.7 0 2.5-.8-.8-.8-1.7 0-2.5z" /></>),
  party: (<><path d="M4 20 9 7l8 8z" /><path d="M14 4l.5 1.5M19 9l1.5.5M17 4l-1 2M20 6l-2 1M13 9c1.5-1.5 3.5-1.5 5 0" /></>),
  music: (<><path d="M9 18V5l11-2v13" /><circle cx="6" cy="18" r="3" /><circle cx="17" cy="16" r="3" /></>),
  hair: (<><circle cx="6" cy="7" r="3" /><circle cx="6" cy="17" r="3" /><path d="M8.5 8.5 20 18M8.5 15.5 20 6" /></>),
  nails: (<><path d="M9 3h6v4H9z" /><path d="M10 7h4l1 3v9a2 2 0 0 1-2 2h-2a2 2 0 0 1-2-2v-9z" /><path d="M9.5 13h5" /></>),
  beauty: (<><path d="M12 3l1.6 4.4L18 9l-4.4 1.6L12 15l-1.6-4.4L6 9l4.4-1.6z" /><path d="M18 15l.8 2.2L21 18l-2.2.8L18 21l-.8-2.2L15 18l2.2-.8z" /></>),
  doctor: (<><path d="M6 3v6a4 4 0 0 0 8 0V3" /><path d="M10 13v2a5 5 0 0 0 10 0v-2" /><circle cx="20" cy="11" r="2" /></>),
  dentist: (<><path d="M7 3c-2 0-3.5 1.7-3.5 4.2 0 2.3 1 4 1.6 6.3C5.8 16.5 6 21 8 21c1.6 0 1.8-4.5 4-4.5s2.4 4.5 4 4.5c2 0 2.2-4.5 2.9-7.5.6-2.3 1.6-4 1.6-6.3C20.5 4.7 19 3 17 3c-2 0-3 1.2-5 1.2S9 3 7 3z" /></>),
  fitness: (<><path d="M6 7v10M18 7v10M3 10v4M21 10v4M6 12h12" /></>),
  sport: (<><circle cx="12" cy="12" r="9" /><path d="m12 7 4 3-1.5 5h-5L8 10z" /><path d="M12 3v4M21 10.5l-5-.5M18 19l-3.5-4M6 19l3.5-4M3 10.5l5-.5" /></>),
  travel: (<><path d="M17.8 19.2 16 11l3.5-3.5C21 6 21.5 4 21 3c-1-.5-3 0-4.5 1.5L13 8 4.8 6.2c-.5-.1-.9.1-1.1.5l-.3.5c-.2.5-.1 1 .3 1.3L9 12l-2 3H4l-1 1 3 2 2 3 1-1v-3l3-2 3.5 5.3c.3.4.8.5 1.3.3l.5-.2c.4-.3.6-.7.5-1.2z" /></>),
  hotel: (<><path d="M3 18V7M3 14h18v4M21 14v-2a3 3 0 0 0-3-3h-7v5" /><circle cx="7" cy="11" r="2" /></>),
  food: (<><path d="M7 3v8M5 3v5a2 2 0 0 0 4 0V3M7 11v10" /><path d="M17 3c-2 2-2.5 4-2.5 7H17v11M17 3v18" /></>),
  work: (<><rect x="3" y="7" width="18" height="13" rx="2" /><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M3 13h18" /></>),
  call: (<><path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.7 2z" /></>),
  school: (<><path d="M2 9l10-5 10 5-10 5z" /><path d="M6 11v5c0 1.7 2.7 3 6 3s6-1.3 6-3v-5M22 9v6" /></>),
  bill: (<><path d="M5 3h14v18l-3-2-2 2-2-2-2 2-2-2-3 2z" /><path d="M9 8h6M9 12h6M9 16h3" /></>),
  delivery: (<><path d="M21 8 12 3 3 8v8l9 5 9-5z" /><path d="m3 8 9 5 9-5M12 13v8M7.5 5.5l9 5" /></>),
  shopping: (<><path d="M6 8h12l-1 13H7z" /><path d="M9 8V6a3 3 0 0 1 6 0v2" /></>),
  car: (<><path d="M5 17h14v-5l-2-5H7l-2 5z" /><path d="M3 12h18M5 17v2M19 17v2" /><circle cx="8" cy="14.5" r="1" /><circle cx="16" cy="14.5" r="1" /></>),
  home: (<><path d="M3 10.5 12 3l9 7.5" /><path d="M5 9.5V20a1 1 0 0 0 1 1h4v-6h4v6h4a1 1 0 0 0 1-1V9.5" /></>),
  pet: (<><circle cx="5.5" cy="10" r="2" /><circle cx="9" cy="5.5" r="2" /><circle cx="15" cy="5.5" r="2" /><circle cx="18.5" cy="10" r="2" /><path d="M8 17c0-2.5 1.8-5 4-5s4 2.5 4 5c0 2-1.5 3-4 3s-4-1-4-3z" /></>),
  family: (<><path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 21.2l8.8-8.8a5.5 5.5 0 0 0 0-7.8z" /></>),
  reply: (<><path d="M9 14 4 9l5-5" /><path d="M4 9h11a5 5 0 0 1 5 5v5" /></>),
  clear: (<><circle cx="12" cy="12" r="9" /><path d="m8 12 3 3 5-6" /></>),
  event: (<><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M3 10h18M8 3v4M16 3v4" /></>),
};

/** Soft tinted chip colour per icon family, so a glance tells you what kind of item it is. */
const TINT: Record<string, string> = {
  birthday: "#f472b6", party: "#f472b6", family: "#f472b6",
  music: "#a78bfa", school: "#a78bfa",
  hair: "#fb923c", nails: "#fb923c", beauty: "#fb923c",
  doctor: "#f87171", dentist: "#f87171",
  fitness: "#34d399", sport: "#34d399", pet: "#34d399",
  travel: "#38bdf8", hotel: "#38bdf8", car: "#38bdf8",
  food: "#fbbf24", shopping: "#fbbf24", delivery: "#fbbf24",
  work: "#60a5fa", call: "#60a5fa", reply: "#60a5fa",
  bill: "#facc15", home: "#94a3b8", event: "#94a3b8", clear: "#4ade80",
};

export function BriefIcon({ name, size = 18 }: { name: string; size?: number }) {
  const key = PATHS[name] ? name : "event";
  return (
    <span className="brief-icon" style={{ ["--tint" as string]: TINT[key] ?? "#94a3b8" }} aria-hidden>
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
        {PATHS[key]}
      </svg>
    </span>
  );
}
