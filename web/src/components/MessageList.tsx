import { TABS, type MessageItem, type Tab, type TabCounts } from "../api";
import { accountColour, colourFor, dayGroup, initials, shortTime, splitAccountName } from "../lib/format";
import { EmptyState } from "./EmptyState";
import { IconArchive, IconCheck, IconClip, IconClose, IconCompose, IconMail, IconMailOpen, IconMenu, IconRefresh, IconSearch, IconTrash } from "./Icons";
import { useEffect, useRef } from "react";

type Props = {
  title: string;
  subtitle?: string;
  items: MessageItem[];
  loading: boolean;
  error: string | null;
  hasMore: boolean;
  selectedId: number | null;
  unreadOnly: boolean | null; // null = toggle not available in this view
  showAccount: boolean;
  onToggleUnread: () => void;
  /** shift = extend a range from the anchor; toggle = Cmd/Ctrl-click to add or remove one message. */
  onSelect: (m: MessageItem, mods?: { shift: boolean; toggle: boolean }) => void;
  /** Multi-selection (2+ messages). */
  multi?: Set<number>;
  onArchive: (m: MessageItem) => void;
  /** Drag a row onto a folder in the sidebar (desktop). */
  onDragMessage?: (m: MessageItem | null) => void;
  onToggleSeen: (m: MessageItem) => void;
  onRefresh: () => void;
  onLoadMore: () => void;
  onMenu: () => void;
  tab: Tab | null; // null = no tabs in this view
  tabCounts: TabCounts | null;
  onTab: (t: Tab) => void;
  search: { open: boolean; value: string; active: boolean; serverPending: boolean; note: string | null };
  onSearchOpen: () => void;
  onSearchChange: (v: string) => void;
  onSearchSubmit: () => void;
  onSearchClose: () => void;
  onCompose: () => void;
  draftMode?: boolean; // rows are drafts: click opens the composer, the only action is delete
  onDeleteDraft?: (m: MessageItem) => void;
};

const TAB_LABEL: Record<Tab, string> = { all: "All", people: "People", reply: "Needs reply", updates: "Updates", newsletters: "Newsletters", spam: "Spam" };

export function MessageList(p: Props) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (p.search.open) input.current?.focus();
  }, [p.search.open]);
  const groups: Array<{ label: string; items: MessageItem[] }> = [];
  for (const m of p.items) {
    const label = dayGroup(m.date);
    const last = groups.at(-1);
    if (last?.label === label) last.items.push(m);
    else groups.push({ label, items: [m] });
  }

  return (
    <section className="list-pane" aria-label="Messages">
      <header className="pane-header">
        <button className="icon-btn mobile-only" onClick={p.onMenu} aria-label="Mailboxes">
          <IconMenu />
        </button>
        <div className="grow">
          <div className="pane-title">{p.title}</div>
          {p.subtitle && <div className="pane-subtitle">{p.subtitle}</div>}
        </div>
        {p.unreadOnly !== null && (
          <button
            className={`toggle ${p.unreadOnly ? "on" : ""}`}
            onClick={p.onToggleUnread}
            role="switch"
            aria-checked={p.unreadOnly}
            title={p.unreadOnly ? "Showing unread only" : "Showing all"}
          >
            <span className="knob" />
          </button>
        )}
        <button className="icon-btn" onClick={p.onCompose} aria-label="New message" title="New message (c)">
          <IconCompose />
        </button>
        <button className={`icon-btn ${p.search.open ? "on" : ""}`} onClick={p.search.open ? p.onSearchClose : p.onSearchOpen} aria-label="Search" title="Search (/)">
          <IconSearch />
        </button>
        {!p.search.active && (
          <button className={`icon-btn ${p.loading ? "spin" : ""}`} onClick={p.onRefresh} aria-label="Refresh" title="Refresh">
            <IconRefresh />
          </button>
        )}
      </header>
      {p.search.open && (
        <form className="search-bar" onSubmit={(e) => { e.preventDefault(); p.onSearchSubmit(); }}>
          <IconSearch size={16} className="search-icon" />
          <input
            ref={input}
            type="search"
            value={p.search.value}
            onChange={(e) => p.onSearchChange(e.target.value)}
            onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), p.onSearchClose())}
            placeholder="Search all mail (Gmail: has:attachment, from:…)"
            aria-label="Search mail"
            enterKeyHint="search"
          />
          {p.search.value && (
            <button type="button" className="icon-btn small" onClick={p.onSearchClose} aria-label="Clear search"><IconClose size={14} /></button>
          )}
        </form>
      )}
      {p.search.active && (
        <div className="search-status muted small">
          {p.search.serverPending ? <><span className="spinner" /> Searching your mail servers…</> : p.search.note}
        </div>
      )}

      {p.tab && p.tabCounts && !p.search.active && (
        <div className="tabs" role="tablist">
          {TABS.filter((t) => t === "all" || t === p.tab || p.tabCounts![t] > 0).map((t) => (
            <button key={t} role="tab" aria-selected={p.tab === t} className={`tab ${p.tab === t ? "on" : ""} ${t === "spam" ? "spam" : ""}`} onClick={() => p.onTab(t)}>
              {TAB_LABEL[t]}
              {t !== "all" && <span className="tab-count">{p.tabCounts![t]}</span>}
            </button>
          ))}
        </div>
      )}
      <div className="list-scroll">
        {p.error && <div className="banner error">{p.error}</div>}
        {p.search.active && !p.loading && !p.search.serverPending && p.items.length === 0 && (
          <div className="empty-search muted">No messages match “{p.search.value}”.</div>
        )}
        {!p.search.active && !p.loading && !p.error && p.items.length === 0 && (
          <EmptyState
            title="All caught up"
            subtitle={p.draftMode ? "No drafts." : p.tab && p.tab !== "all" ? `Nothing in ${TAB_LABEL[p.tab]}.` : p.unreadOnly ? "Nothing unread right now." : "This folder is empty."}
          />
        )}
        {groups.map((g) => (
          <div key={g.label}>
            <div className="group-label">{g.label}</div>
            {g.items.map((m) => {
              const sender = m.from.name || m.from.address || "(unknown sender)";
              return (
                <div
                  key={m.id}
                  className={`row ${m.seen ? "" : "unread"} ${p.selectedId === m.id && !p.multi?.size ? "selected" : ""} ${p.multi?.has(m.id) ? "multi-selected" : ""}`}
                  onMouseDown={(e) => e.shiftKey && e.preventDefault()} // no text selection on shift-click
                  onClick={(e) => p.onSelect(m, { shift: e.shiftKey, toggle: e.metaKey || e.ctrlKey })}
                  draggable={!p.draftMode && !!p.onDragMessage}
                  onDragStart={(e) => {
                    e.dataTransfer.effectAllowed = "move";
                    e.dataTransfer.setData("text/plain", m.subject || "(no subject)"); // Firefox needs some data
                    const ghost = document.createElement("div");
                    ghost.className = "drag-ghost";
                    ghost.textContent = p.multi?.has(m.id) && p.multi.size > 1 ? `${p.multi.size} messages` : m.subject || "(no subject)";
                    document.body.appendChild(ghost);
                    e.dataTransfer.setDragImage(ghost, 12, 14);
                    window.setTimeout(() => ghost.remove(), 0);
                    p.onDragMessage?.(m);
                  }}
                  onDragEnd={() => p.onDragMessage?.(null)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => e.key === "Enter" && p.onSelect(m)}
                >
                  {p.multi?.has(m.id) ? (
                    <div className="avatar checked" aria-label="selected">
                      <IconCheck size={18} />
                    </div>
                  ) : (
                    <div className="avatar" style={{ background: colourFor(m.from.address) }}>
                      {initials(m.from.name, m.from.address)}
                    </div>
                  )}
                  <div className="row-main">
                    <div className="row-top">
                      {!m.seen && <span className="unread-dot" aria-label="unread" />}
                      <span className="sender ellipsis">{sender}</span>
                      <span className="time">{shortTime(m.date)}</span>
                    </div>
                    <div className="subject ellipsis">
                      {m.draftStatus === "pending" && <span className="badge saving">Saving…</span>}
                      {m.draftStatus === "error" && (
                        <span className="badge spam" title={`Saved here, but not yet in the account's Drafts folder: ${m.draftError ?? "unknown error"}. Retrying.`}>
                          Not synced
                        </span>
                      )}
                      {m.triage?.isSpam && <span className="badge spam">Spam?</span>}
                      {m.triage?.needsReply && <span className="badge reply">Reply</span>}
                      {m.hasAttachments && <IconClip size={13} className="inline-icon" />}
                      {m.subject || "(no subject)"}
                    </div>
                    <div className="snippet ellipsis">
                      {p.showAccount && (
                        <span className="acct-chip" title={m.accountName}>
                          <span className="dot" style={{ background: accountColour(m.accountId, m.accountColour) }} />
                          {splitAccountName(m.accountName, "").email || splitAccountName(m.accountName, "").label}
                        </span>
                      )}
                      {m.triage?.summary ? <span className="ai-snippet">{m.triage.summary}</span> : (m.snippet ?? "")}
                    </div>
                  </div>
                  <div className="row-actions" onClick={(e) => e.stopPropagation()}>
                    {p.draftMode ? (
                      <button className="icon-btn small" title="Delete draft" onClick={() => p.onDeleteDraft?.(m)}>
                        <IconTrash size={16} />
                      </button>
                    ) : (
                      <>
                        <button className="icon-btn small" title={m.seen ? "Mark unread (u)" : "Mark read (u)"} onClick={() => p.onToggleSeen(m)}>
                          {m.seen ? <IconMail size={16} /> : <IconMailOpen size={16} />}
                        </button>
                        <button className="icon-btn small" title="Archive (e)" onClick={() => p.onArchive(m)}>
                          <IconArchive size={16} />
                        </button>
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        ))}
        {p.hasMore && (
          <button className="btn ghost load-more" onClick={p.onLoadMore} disabled={p.loading}>
            {p.loading ? "Loading…" : "Load more"}
          </button>
        )}
      </div>
    </section>
  );
}
