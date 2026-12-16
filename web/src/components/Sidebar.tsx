import { useEffect, useState } from "react";
import type { AccountTree, Folder } from "../api";
import { accountColour, splitAccountName } from "../lib/format";
import { AccountAvatar } from "./AccountAvatar";
import { FolderIcon, IconDraft, IconInbox } from "./Icons";
import type { View } from "../lib/route";

const ORDER = ["\\Inbox", "\\Flagged", "\\Drafts", "\\Sent", "\\Archive", "\\Junk", "\\Trash"];
const rank = (f: Folder) => {
  const i = ORDER.indexOf(f.specialUse ?? "");
  return i === -1 ? ORDER.length : i;
};
const parentOf = (path: string) => {
  const i = path.lastIndexOf("/");
  return i > 0 ? path.slice(0, i) : null;
};

/**
 * Order folders (special-use first, then by path so children follow parents), work out indentation from
 * ancestors that are actually listed, and split off empty non-system folders behind "More folders".
 */
function arrange(folders: Folder[]) {
  const paths = new Set(folders.map((f) => f.path));
  const depth = (f: Folder) => {
    if (f.specialUse) return 0;
    let d = 0;
    for (let p = parentOf(f.path); p; p = parentOf(p)) if (paths.has(p)) d++;
    return d;
  };
  const keep = new Set<string>();
  for (const f of folders) {
    const empty = !f.specialUse && f.total === 0 && !f.unread;
    if (empty) continue;
    for (let p: string | null = f.path; p; p = parentOf(p)) keep.add(p);
  }
  const sorted = [...folders].sort((x, y) => rank(x) - rank(y) || x.path.localeCompare(y.path));
  return {
    main: sorted.filter((f) => keep.has(f.path)).map((f) => ({ f, depth: depth(f) })),
    more: sorted.filter((f) => !keep.has(f.path)).map((f) => ({ f, depth: depth(f) })),
  };
}

function loadCollapsed(): Record<number, boolean> {
  try {
    return JSON.parse(localStorage.getItem("ui.collapsed") ?? "{}");
  } catch {
    return {};
  }
}

/** What's being dragged: one or more messages. accountId/folderId are -1 when the messages are mixed. */
export type Dragging = { ids: number[]; accountId: number; folderId: number };

export function Sidebar(props: {
  accounts: AccountTree[];
  unread: number;
  view: View;
  onNavigate: (v: View) => void;
  /** A message being dragged from the list: only its own account's other folders accept it. */
  dragging?: Dragging | null;
  onDropMessage?: (folder: Folder) => void;
}) {
  const { accounts, unread, view, onNavigate, dragging } = props;
  const [over, setOver] = useState<number | null>(null);
  useEffect(() => {
    if (!dragging) setOver(null);
  }, [dragging]);
  const canDrop = (accountId: number, f: Folder) => !!dragging && accountId === dragging.accountId && f.id !== dragging.folderId && f.specialUse !== "\\Drafts";
  const draftCount = accounts.reduce((n, a) => n + (a.drafts ?? 0), 0);
  const [collapsed, setCollapsed] = useState<Record<number, boolean>>(loadCollapsed);
  const [showMore, setShowMore] = useState<Record<number, boolean>>({});
  useEffect(() => {
    try {
      localStorage.setItem("ui.collapsed", JSON.stringify(collapsed));
    } catch {
      /* storage blocked: fine */
    }
  }, [collapsed]);

  return (
    <nav className={`sidebar ${dragging ? "dragging" : ""}`} aria-label="Mailboxes">
      <div className="sidebar-title">Mail</div>
      <button className={`nav-item ${view.kind === "inbox" ? "active" : ""}`} onClick={() => onNavigate({ kind: "inbox" })}>
        <IconInbox />
        <span className="grow">Unified Inbox</span>
        {unread > 0 && <span className="count">{unread}</span>}
      </button>
      {draftCount > 0 && (
        <button className={`nav-item ${view.kind === "drafts" ? "active" : ""}`} onClick={() => onNavigate({ kind: "drafts" })}>
          <IconDraft />
          <span className="grow">Drafts</span>
          <span className="count subtle">{draftCount}</span>
        </button>
      )}

      <div className="sidebar-section">Accounts</div>
      {accounts.map((a) => {
        const dragHere = dragging?.accountId === a.id;
        const open = !collapsed[a.id] || dragHere; // the dragged message's account opens while dragging
        const { label, email } = splitAccountName(a.name, a.email);
        const err = a.sync?.state === "error";
        const { main, more } = arrange(a.folders);
        const visible = showMore[a.id] || dragHere ? [...main, ...more] : main; // empty folders are valid targets too
        return (
          <div key={a.id} className={`account ${dragging && !dragHere ? "drop-off" : ""}`}>
            <button className="account-head" onClick={() => setCollapsed((c) => ({ ...c, [a.id]: open }))} aria-expanded={open} title={open ? "Hide folders" : "Show folders"}>
              <AccountAvatar id={a.id} email={a.email} colour={accountColour(a.id, a.colour)} />
              <span className="account-name">
                <span className="label">{label}</span>
                {email && <span className="email">{email}</span>}
              </span>
              {err && <span className="sync-err" title={a.sync?.lastError ?? "Sync error"}>!</span>}
            </button>
            {open && (
              <div className="folders">
                {visible.map(({ f, depth }) => {
                  const active = view.kind === "folder" && view.id === f.id;
                  const ok = canDrop(a.id, f);
                  const drop = !dragging ? "" : ok ? (over === f.id ? "drop-ok drop-over" : "drop-ok") : "drop-off";
                  return (
                    <button
                      key={f.id}
                      className={`nav-item folder ${active ? "active" : ""} ${drop}`}
                      style={{ paddingLeft: 30 + depth * 14 }}
                      onClick={() => onNavigate({ kind: "folder", id: f.id })}
                      onDragEnter={(e) => {
                        if (ok) e.preventDefault(); // Safari wants dragenter cancelled too
                      }}
                      onDragOver={(e) => {
                        if (!ok) return;
                        e.preventDefault(); // accept the drop
                        e.dataTransfer.dropEffect = "move";
                        if (over !== f.id) setOver(f.id);
                      }}
                      onDragLeave={() => setOver((o) => (o === f.id ? null : o))}
                      onDrop={(e) => {
                        if (!ok) return;
                        e.preventDefault();
                        setOver(null);
                        props.onDropMessage?.(f);
                      }}
                      title={f.path}
                    >
                      <FolderIcon specialUse={f.specialUse} size={16} />
                      <span className="grow ellipsis">{f.specialUse === "\\Inbox" ? "Inbox" : f.name}</span>
                      {!!f.unread && <span className="count subtle">{f.unread}</span>}
                    </button>
                  );
                })}
                {more.length > 0 && !dragHere && (
                  <button className="nav-item folder more-toggle" style={{ paddingLeft: 30 }} onClick={() => setShowMore((m) => ({ ...m, [a.id]: !m[a.id] }))}>
                    <span className="grow muted">{showMore[a.id] ? "Fewer folders" : `${more.length} empty folder${more.length === 1 ? "" : "s"}`}</span>
                  </button>
                )}
              </div>
            )}
          </div>
        );
      })}
      {accounts.length === 0 && <p className="muted small pad">No accounts yet. Add one in Settings.</p>}
    </nav>
  );
}
