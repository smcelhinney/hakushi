import { useEffect, useState } from "react";

export type View = { kind: "inbox" } | { kind: "folder"; id: number } | { kind: "calendar" } | { kind: "today" } | { kind: "drafts" };
export type Route = { view: View; messageId: number | null };

// #/inbox  #/inbox/m/12  #/folder/3  #/folder/3/m/12
export function parseHash(hash: string): Route {
  const parts = hash.replace(/^#\/?/, "").split("/").filter(Boolean);
  let view: View = { kind: "inbox" };
  let i = 0;
  if (parts[0] === "calendar") return { view: { kind: "calendar" }, messageId: null };
  if (parts[0] === "drafts") return { view: { kind: "drafts" }, messageId: null };
  if (parts[0] === "today" || parts.length === 0) return { view: { kind: "today" }, messageId: null }; // Today is the home screen
  if (parts[0] === "folder" && /^\d+$/.test(parts[1] ?? "")) {
    view = { kind: "folder", id: Number(parts[1]) };
    i = 2;
  } else if (parts[0] === "inbox") i = 1;
  const messageId = parts[i] === "m" && /^\d+$/.test(parts[i + 1] ?? "") ? Number(parts[i + 1]) : null;
  return { view, messageId };
}

export function toHash(r: Route): string {
  if (r.view.kind === "calendar") return "#/calendar";
  if (r.view.kind === "today") return "#/today";
  if (r.view.kind === "drafts") return "#/drafts";
  const v = r.view.kind === "inbox" ? "#/inbox" : `#/folder/${r.view.id}`;
  return r.messageId ? `${v}/m/${r.messageId}` : v;
}

export const sameView = (a: View, b: View) =>
  a.kind === b.kind && (a.kind !== "folder" || (b.kind === "folder" && a.id === b.id));

export function useRoute(): [Route, (r: Route, replace?: boolean) => void] {
  const [route, setRoute] = useState(() => parseHash(location.hash));
  useEffect(() => {
    const on = () => setRoute(parseHash(location.hash));
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);
  const go = (r: Route, replace = false) => {
    const h = toHash(r);
    if (h === location.hash) return;
    if (replace) history.replaceState(null, "", h);
    else history.pushState(null, "", h);
    setRoute(r);
  };
  return [route, go];
}
