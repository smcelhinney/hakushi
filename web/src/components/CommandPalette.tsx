// Cmd+K / Ctrl+K: one box to jump anywhere. Commands, mail (cached first, then your mail servers) and calendar events.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, type AccountTree, type CalEvent, type MessageItem } from "../api";
import { addDays, fmtTime, parseEventTime, sameDay, startOfDay } from "../lib/dates";
import { accountColour, shortTime, splitAccountName } from "../lib/format";
import { looksLikeEmail, rank, searchEvents } from "../lib/palette";
import type { SettingsTab } from "./Settings";
import type { View } from "../lib/route";
import { IconCalendar, IconCompose, IconDraft, IconFolder, IconHome, IconInbox, IconRefresh, IconSearch, IconSettings, IconSparkle } from "./Icons";

export const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
export const PALETTE_SHORTCUT = isMac ? "⌘K" : "Ctrl K";

export type PaletteActions = {
  navigate: (v: View) => void;
  openMessage: (id: number) => void;
  openEvent: (e: CalEvent) => void;
  compose: (to?: string) => void;
  settings: (tab: SettingsTab) => void;
  setMode: (mode: "light" | "dark" | "system") => void;
  refresh: () => void;
  showAllResults: (q: string) => void;
  signOut: () => void;
};

type Command = { id: string; label: string; hint?: string; keywords?: string; icon: ReactNode; shortcut?: string; suggested?: boolean; run: () => void };
type Row =
  | { kind: "command"; key: string; cmd: Command }
  | { kind: "mail"; key: string; m: MessageItem }
  | { kind: "event"; key: string; e: CalEvent }
  | { kind: "all"; key: string; q: string; count: number };

const SETTINGS: Array<[SettingsTab, string, string]> = [
  ["accounts", "Accounts", "mail imap smtp add account"],
  ["calendars", "Calendars", "caldav"],
  ["ai", "AI", "keys models spam threshold triage"],
  ["today", "Home screen", "today background photo unsplash brief"],
  ["appearance", "Appearance", "theme colours colors accent font density dark light"],
  ["blocked", "Senders", "blocked trusted block spam allow"],
  ["mcp", "MCP", "assistants claude chatgpt tokens connected apps"],
  ["about", "About", "version"],
];

const MAIL_LIMIT = 8;

export function CommandPalette({ accounts, actions, onClose }: { accounts: AccountTree[]; actions: PaletteActions; onClose: () => void }) {
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const [mail, setMail] = useState<MessageItem[]>([]);
  const [mailQ, setMailQ] = useState("");
  const [serverPending, setServerPending] = useState(false);
  const [events, setEvents] = useState<CalEvent[] | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const req = useRef(0);
  const query = q.trim();

  useEffect(() => inputRef.current?.focus(), []);

  // Events from two months back to eleven months ahead (the server allows ~13 months per request), loaded once per opening and filtered as you type.
  useEffect(() => {
    const today = startOfDay(new Date());
    api.calEvents(addDays(today, -60), addDays(today, 330)).then(setEvents).catch(() => setEvents([]));
  }, []);

  // Mail: cached results almost at once, the mail servers' results when you pause.
  useEffect(() => {
    const id = ++req.current;
    if (query.length < 2) {
      setMail([]);
      setMailQ("");
      setServerPending(false);
      return;
    }
    const t1 = setTimeout(async () => {
      const r = await api.search(query, "local").catch(() => ({ items: [] as MessageItem[] }));
      if (id !== req.current) return;
      setMail(r.items);
      setMailQ(query);
    }, 120);
    const t2 = setTimeout(async () => {
      setServerPending(true);
      const r = await api.search(query, "server").catch(() => ({ items: [] as MessageItem[] }));
      if (id !== req.current) return;
      setServerPending(false);
      setMail((cur) => {
        const merged = new Map(cur.map((m) => [m.id, m]));
        for (const m of r.items) merged.set(m.id, m);
        return [...merged.values()].sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""));
      });
      setMailQ(query);
    }, 750);
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
    };
  }, [query]);

  const commands = useMemo<Command[]>(() => {
    const cmds: Command[] = [
      { id: "home", label: "Go to Home", keywords: "today brief", icon: <IconHome size={16} />, suggested: true, run: () => actions.navigate({ kind: "today" }) },
      { id: "inbox", label: "Go to Unified Inbox", keywords: "mail", icon: <IconInbox size={16} />, suggested: true, run: () => actions.navigate({ kind: "inbox" }) },
      { id: "calendar", label: "Go to Calendar", keywords: "events schedule", icon: <IconCalendar size={16} />, suggested: true, run: () => actions.navigate({ kind: "calendar" }) },
      { id: "drafts", label: "Go to Drafts", icon: <IconDraft size={16} />, run: () => actions.navigate({ kind: "drafts" }) },
      { id: "compose", label: "New message", keywords: "compose write email", icon: <IconCompose size={16} />, shortcut: "C", suggested: true, run: () => actions.compose() },
      { id: "refresh", label: "Check for new mail", keywords: "refresh sync", icon: <IconRefresh size={16} />, run: () => actions.refresh() },
      { id: "dark", label: "Switch to dark mode", keywords: "theme appearance ink night", icon: <IconSparkle size={16} />, run: () => actions.setMode("dark") },
      { id: "light", label: "Switch to light mode", keywords: "theme appearance paper day", icon: <IconSparkle size={16} />, run: () => actions.setMode("light") },
      { id: "system", label: "Match system light or dark", keywords: "theme appearance auto mode", icon: <IconSparkle size={16} />, run: () => actions.setMode("system") },
      ...SETTINGS.map(([tab, name, kw]): Command => ({ id: `settings-${tab}`, label: `Settings: ${name}`, keywords: `preferences ${kw}`, icon: <IconSettings size={16} />, suggested: tab === "accounts", run: () => actions.settings(tab) })),
      { id: "signout", label: "Sign out", keywords: "log out logout", icon: <IconSettings size={16} />, run: () => actions.signOut() },
    ];
    for (const a of accounts) {
      const { label } = splitAccountName(a.name, a.email);
      for (const f of a.folders) {
        const name = f.specialUse === "\\Inbox" ? "Inbox" : f.name;
        cmds.push({ id: `folder-${f.id}`, label: name, hint: label, keywords: `folder ${f.path} ${label} ${a.email}`, icon: <IconFolder size={16} />, run: () => actions.navigate({ kind: "folder", id: f.id }) });
      }
    }
    return cmds;
  }, [accounts, actions]);

  const sections = useMemo(() => {
    const out: Array<{ title: string; rows: Row[]; note?: string }> = [];
    if (!query) {
      out.push({ title: "Suggestions", rows: commands.filter((c) => c.suggested).map((cmd) => ({ kind: "command", key: cmd.id, cmd })) });
      return out;
    }
    const cmdRows: Row[] = rank(commands, query, (c) => [c.label, `${c.hint ?? ""} ${c.keywords ?? ""}`])
      .slice(0, 6)
      .map((cmd) => ({ kind: "command", key: cmd.id, cmd }));
    if (looksLikeEmail(query)) {
      const to = query;
      cmdRows.unshift({ kind: "command", key: "compose-to", cmd: { id: "compose-to", label: `New message to ${to}`, icon: <IconCompose size={16} />, run: () => actions.compose(to) } });
    }
    const evs = events ? searchEvents(events, query) : [];
    const mailRows: Row[] = mail.slice(0, MAIL_LIMIT).map((m) => ({ kind: "mail", key: `m${m.id}`, m }));
    const noMail = mailQ === query && !mail.length && !serverPending;
    if (query.length >= 2 && !noMail) mailRows.push({ kind: "all", key: "all", q: query, count: mail.length });
    const mailNote = query.length < 2 ? undefined : serverPending ? "Searching your mail servers…" : mailQ === query && !mail.length ? "No matching mail" : undefined;
    // Commands first when one matches the start of what you typed; otherwise mail leads.
    const strongCmd = cmdRows.length > 0 && cmdRows[0]!.kind === "command" && cmdRows[0]!.cmd.label.toLowerCase().includes(query.toLowerCase());
    const mailSection = { title: "Mail", rows: mailRows, note: mailNote };
    const cmdSection = { title: "Go to and do", rows: cmdRows };
    if (strongCmd) out.push(cmdSection, mailSection);
    else out.push(mailSection, cmdSection);
    if (evs.length) out.push({ title: "Calendar", rows: evs.map((e) => ({ kind: "event", key: `e${e.id}`, e })) });
    return out.filter((s) => s.rows.length || s.note);
  }, [query, commands, mail, mailQ, serverPending, events, actions]);

  const rows = useMemo(() => sections.flatMap((s) => s.rows), [sections]);
  useEffect(() => setActive(0), [query]);
  useEffect(() => {
    if (active >= rows.length) setActive(Math.max(0, rows.length - 1));
  }, [rows.length, active]);
  useEffect(() => {
    listRef.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const run = (row: Row | undefined, allResults = false) => {
    if (allResults && query.length >= 2) {
      onClose();
      return actions.showAllResults(query);
    }
    if (!row) return;
    onClose();
    if (row.kind === "command") row.cmd.run();
    else if (row.kind === "mail") actions.openMessage(row.m.id);
    else if (row.kind === "event") actions.openEvent(row.e);
    else actions.showAllResults(row.q);
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown" || (e.ctrlKey && e.key === "n")) {
      e.preventDefault();
      setActive((i) => (rows.length ? (i + 1) % rows.length : 0));
    } else if (e.key === "ArrowUp" || (e.ctrlKey && e.key === "p")) {
      e.preventDefault();
      setActive((i) => (rows.length ? (i - 1 + rows.length) % rows.length : 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      run(rows[active], e.metaKey || e.ctrlKey);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation(); // don't also close a dialog or message underneath
      if (q) setQ("");
      else onClose();
    }
  };

  let index = -1;
  return (
    <div className="palette-scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="palette" role="dialog" aria-modal="true" aria-label="Search and commands" onKeyDown={onKey}>
        <div className="palette-input">
          <IconSearch size={18} />
          <input
            ref={inputRef}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search mail and events, or type a command"
            aria-label="Search mail and events, or type a command"
            role="combobox"
            aria-expanded="true"
            aria-controls="palette-list"
            aria-activedescendant={rows[active] ? `palette-row-${active}` : undefined}
            spellCheck={false}
            autoComplete="off"
          />
          {serverPending && <span className="palette-spinner" aria-hidden="true" />}
          <kbd>esc</kbd>
        </div>
        <div className="palette-list" id="palette-list" role="listbox" ref={listRef}>
          {sections.map((s) => (
            <div key={s.title} className="palette-section" role="group" aria-label={s.title}>
              <div className="palette-heading">{s.title}</div>
              {s.rows.map((row) => {
                index++;
                const i = index;
                return (
                  <div
                    key={row.key}
                    id={`palette-row-${i}`}
                    data-index={i}
                    role="option"
                    aria-selected={i === active}
                    className={`palette-row ${i === active ? "active" : ""}`}
                    onMouseMove={() => i !== active && setActive(i)}
                    onClick={() => run(row)}
                  >
                    <RowBody row={row} />
                  </div>
                );
              })}
              {s.note && <div className="palette-note">{s.note}</div>}
            </div>
          ))}
          {!sections.length && <div className="palette-empty">Nothing matches “{query}”.</div>}
        </div>
        <div className="palette-foot">
          <span><kbd>↑</kbd><kbd>↓</kbd> move</span>
          <span><kbd>↵</kbd> open</span>
          {query.length >= 2 && <span><kbd>{isMac ? "⌘" : "Ctrl"}</kbd><kbd>↵</kbd> all mail results</span>}
        </div>
      </div>
    </div>
  );
}

function RowBody({ row }: { row: Row }) {
  if (row.kind === "command") {
    const c = row.cmd;
    return (
      <>
        <span className="palette-icon">{c.icon}</span>
        <span className="palette-main"><span className="palette-title">{c.label}</span>{c.hint && <span className="palette-sub">{c.hint}</span>}</span>
        {c.shortcut && <kbd>{c.shortcut}</kbd>}
      </>
    );
  }
  if (row.kind === "mail") {
    const m = row.m;
    return (
      <>
        <span className="palette-icon"><span className="palette-dot" style={{ background: accountColour(m.accountId, m.accountColour) }} /></span>
        <span className="palette-main">
          <span className={`palette-title ${m.seen ? "" : "unread"}`}>{m.from.name || m.from.address || "Unknown sender"}</span>
          <span className="palette-sub">{m.subject || "(no subject)"}</span>
        </span>
        <span className="palette-meta">{shortTime(m.date)}</span>
      </>
    );
  }
  if (row.kind === "event") {
    const e = row.e;
    return (
      <>
        <span className="palette-icon"><span className="palette-dot square" style={{ background: e.colour ?? "var(--accent)" }} /></span>
        <span className="palette-main">
          <span className="palette-title">{e.title || "(no title)"}</span>
          <span className="palette-sub">{[e.location, e.calendar].filter(Boolean).join(" · ")}</span>
        </span>
        <span className="palette-meta">{eventWhen(e)}</span>
      </>
    );
  }
  return (
    <>
      <span className="palette-icon"><IconSearch size={16} /></span>
      <span className="palette-main"><span className="palette-title">Show all mail results for “{row.q}”</span></span>
      <span className="palette-meta">{row.count ? `${row.count}${row.count >= 50 ? "+" : ""}` : ""}</span>
    </>
  );
}

function eventWhen(e: CalEvent): string {
  const s = parseEventTime(e.start);
  const now = new Date();
  const day = sameDay(s, now)
    ? "Today"
    : sameDay(s, addDays(startOfDay(now), 1))
      ? "Tomorrow"
      : s.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", ...(s.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}) });
  return e.allDay ? day : `${day} ${fmtTime(s)}`;
}
