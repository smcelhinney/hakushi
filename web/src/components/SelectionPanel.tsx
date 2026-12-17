import { useState } from "react";
import type { AccountTree, Folder, MessageItem } from "../api";
import { splitAccountName } from "../lib/format";
import { IconArchive, IconBlock, IconClose, IconFolder } from "./Icons";

/** Background art: a small stack of envelopes. */
const Envelopes = () => (
  <svg className="sel-art" viewBox="0 0 160 120" aria-hidden fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinejoin="round" strokeLinecap="round">
    <g transform="rotate(-10 60 70)" opacity=".45">
      <rect x="18" y="40" width="84" height="56" rx="7" />
      <path d="m20 44 40 28 40-28" />
    </g>
    <g transform="rotate(8 100 60)" opacity=".7">
      <rect x="58" y="24" width="84" height="56" rx="7" />
      <path d="m60 28 40 28 40-28" />
    </g>
    <g>
      <rect x="38" y="48" width="84" height="56" rx="7" fill="var(--bg-reader)" />
      <path d="m40 52 40 28 40-28" />
    </g>
  </svg>
);

const folderLabel = (f: Folder) => (f.specialUse === "\\Inbox" ? "Inbox" : f.path);

/** Right-hand panel shown instead of the reader when several messages are selected. */
export function SelectionPanel(props: {
  items: MessageItem[];
  accounts: AccountTree[];
  onArchive: () => void;
  onMove: (folder: Folder) => void;
  onClear: () => void;
  /** Opens the block dialog for the selection's senders. */
  onBlock?: () => void;
}) {
  const { items, accounts } = props;
  const [moving, setMoving] = useState(false);
  const accountIds = [...new Set(items.map((m) => m.accountId))];
  const account = accountIds.length === 1 ? accounts.find((a) => a.id === accountIds[0]) : undefined;
  const unread = items.filter((m) => !m.seen).length;
  const who = account
    ? splitAccountName(account.name, account.email).email || account.email
    : `${accountIds.length} accounts`;

  return (
    <section className="reader-pane placeholder selection-pane" aria-label="Selection">
      <Envelopes />
      <div className="sel-body">
        <div className="sel-count">{items.length} messages selected</div>
        <div className="sel-sub muted">
          {who}
          {unread > 0 && ` · ${unread} unread`}
        </div>
        <div className="sel-actions">
          <button className="btn primary" onClick={props.onArchive} title="Archive (e)">
            <IconArchive size={16} /> Archive
          </button>
          <button
            className="btn"
            onClick={() => setMoving(true)}
            disabled={!account}
            title={account ? "Move to a folder" : "Moving works when all selected messages are from one account"}
          >
            <IconFolder size={16} /> Move…
          </button>
          {props.onBlock && (
            <button className="btn" onClick={props.onBlock} title="Block everyone who sent these messages">
              <IconBlock size={16} /> Block senders…
            </button>
          )}
          <button className="btn ghost" onClick={props.onClear} title="Clear selection (Esc)">
            Clear
          </button>
        </div>
        {!account && <p className="muted small sel-note">Select messages from one account to move them.</p>}
      </div>
      {moving && account && (
        <MoveDialog
          account={account}
          items={items}
          onCancel={() => setMoving(false)}
          onMove={(f) => {
            setMoving(false);
            props.onMove(f);
          }}
        />
      )}
    </section>
  );
}

function MoveDialog(props: { account: AccountTree; items: MessageItem[]; onCancel: () => void; onMove: (f: Folder) => void }) {
  const sources = new Set(props.items.map((m) => m.folderId));
  // Everything except Drafts (managed separately) and the one folder all the messages are already in.
  const folders = props.account.folders
    .filter((f) => f.specialUse !== "\\Drafts" && !(sources.size === 1 && sources.has(f.id)))
    .sort((a, b) => (a.specialUse === "\\Inbox" ? -1 : b.specialUse === "\\Inbox" ? 1 : a.path.localeCompare(b.path)));
  const [folderId, setFolderId] = useState<number | "">("");
  const chosen = folders.find((f) => f.id === folderId);
  return (
    <div className="modal-backdrop light" onMouseDown={(e) => e.target === e.currentTarget && props.onCancel()}>
      <form
        className="ev-editor move-dialog"
        role="dialog"
        aria-label="Move messages"
        onSubmit={(e) => {
          e.preventDefault();
          if (chosen) props.onMove(chosen);
        }}
      >
        <header className="cmp-head">
          <strong className="grow">
            Move {props.items.length} messages
          </strong>
          <button type="button" className="icon-btn" onClick={props.onCancel} aria-label="Close">
            <IconClose />
          </button>
        </header>
        <div className="ev-form">
          <label className="ev-row">
            <span>Folder</span>
            <select autoFocus value={folderId} onChange={(e) => setFolderId(e.target.value ? Number(e.target.value) : "")}>
              <option value="">Choose a folder…</option>
              {folders.map((f) => (
                <option key={f.id} value={f.id}>
                  {folderLabel(f)}
                </option>
              ))}
            </select>
          </label>
          <p className="muted small">In {splitAccountName(props.account.name, props.account.email).email || props.account.email}</p>
        </div>
        <footer className="cmp-foot">
          <span className="grow" />
          <button type="button" className="btn ghost" onClick={props.onCancel}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={!chosen}>
            Move
          </button>
        </footer>
      </form>
    </div>
  );
}
