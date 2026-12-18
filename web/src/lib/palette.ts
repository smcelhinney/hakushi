// Matching and ranking for the Cmd+K palette. Pure functions so they can be tested.
import type { CalEvent } from "../api";
import { parseEventTime } from "./dates";

const norm = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "");

/**
 * How well `query` matches `label` (plus extra keywords). 0 = no match. Every word of the query must appear;
 * matches at the start of the label, or at the start of a word, rank higher.
 */
export function matchScore(query: string, label: string, keywords = ""): number {
  const q = norm(query.trim());
  if (!q) return 1;
  const l = norm(label);
  const hay = `${l} ${norm(keywords)}`;
  const words = q.split(/\s+/);
  let score = 0;
  for (const w of words) {
    const i = hay.indexOf(w);
    if (i === -1) return 0;
    const atWord = i === 0 || /[\s\-_/.@(]/.test(hay[i - 1]!);
    score += i < l.length ? (atWord ? 3 : 1.5) : atWord ? 1 : 0.5;
  }
  if (l.startsWith(q)) score += 4;
  return score;
}

/** Rank items by `matchScore`, best first, dropping non-matches. Ties keep their original order. */
export function rank<T>(items: T[], query: string, text: (t: T) => [label: string, keywords?: string]): T[] {
  return items
    .map((item, i) => {
      const [label, kw] = text(item);
      return { item, i, s: matchScore(query, label, kw) };
    })
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map((x) => x.item);
}

/**
 * Events matching the query, one per event (the next occurrence of a repeating one, else its latest),
 * upcoming first in date order, then past ones most recent first.
 */
export function searchEvents(events: CalEvent[], query: string, now = new Date(), limit = 6): CalEvent[] {
  if (!query.trim()) return [];
  const best = new Map<string, CalEvent>();
  const t = (e: CalEvent) => parseEventTime(e.end).getTime();
  for (const e of events) {
    if (!matchScore(query, e.title, `${e.location ?? ""} ${e.calendar}`)) continue;
    const key = `${e.calendarId}:${e.uid}`;
    const cur = best.get(key);
    if (!cur) best.set(key, e);
    else {
      const eFuture = t(e) >= now.getTime();
      const curFuture = t(cur) >= now.getTime();
      // Prefer a future occurrence; among future ones the soonest; among past ones the latest.
      if ((eFuture && !curFuture) || (eFuture && curFuture && t(e) < t(cur)) || (!eFuture && !curFuture && t(e) > t(cur))) best.set(key, e);
    }
  }
  const list = [...best.values()];
  const upcoming = list.filter((e) => t(e) >= now.getTime()).sort((a, b) => t(a) - t(b));
  const past = list.filter((e) => t(e) < now.getTime()).sort((a, b) => t(b) - t(a));
  return [...upcoming, ...past].slice(0, limit);
}

export const looksLikeEmail = (s: string) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s.trim());
