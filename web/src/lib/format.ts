const DAY = 86_400_000;

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** "Today", "Yesterday", "Monday", "12 December", "12 December 2025". */
export function dayGroup(iso: string | null, now = new Date()): string {
  if (!iso) return "Unknown date";
  const d = new Date(iso);
  const diff = Math.round((startOfDay(now) - startOfDay(d)) / DAY);
  if (diff <= 0) return "Today";
  if (diff === 1) return "Yesterday";
  if (diff < 7) return d.toLocaleDateString(undefined, { weekday: "long" });
  return d.toLocaleDateString(undefined, {
    day: "numeric",
    month: "long",
    ...(d.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}),
  });
}

/** Time for today, short date otherwise. */
export function shortTime(iso: string | null, now = new Date()): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (startOfDay(d) === startOfDay(now)) return d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

export function fullDate(iso: string | null): string {
  if (!iso) return "";
  return new Date(iso).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

export function initials(name: string | null, address: string | null): string {
  const src = (name || address || "?").replace(/["'<>]/g, "").trim();
  const words = src.split(/[\s._@-]+/).filter(Boolean);
  const letters = words.length >= 2 ? words[0]![0]! + words[1]![0]! : src.slice(0, 2);
  return letters.toUpperCase();
}

const AVATAR_COLOURS = ["#7c3aed", "#2563eb", "#0891b2", "#059669", "#ca8a04", "#ea580c", "#dc2626", "#db2777", "#4f46e5", "#0d9488"];
export function colourFor(key: string | null): string {
  let h = 0;
  for (const ch of key ?? "") h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return AVATAR_COLOURS[h % AVATAR_COLOURS.length]!;
}

export const ACCOUNT_COLOURS = ["#3b82f6", "#f59e0b", "#10b981", "#ec4899", "#8b5cf6", "#06b6d4"];
export const accountColour = (id: number, colour: string | null) => colour ?? ACCOUNT_COLOURS[(id - 1) % ACCOUNT_COLOURS.length]!;

/** "Spacemail (me@x.ai)" → { label: "Spacemail", email: "me@x.ai" } */
export function splitAccountName(name: string, email: string): { label: string; email: string } {
  const m = name.match(/^(.*) \(([^)]+)\)$/);
  return m ? { label: m[1]!, email: m[2]! } : { label: name, email: name === email ? "" : email };
}
