import { useEffect, useRef, useState } from "react";
import { api, type AccountTree, type Draft } from "../api";
import { accountColour, splitAccountName } from "../lib/format";
import { IconClose } from "./Icons";

export const splitList = (s: string) => s.split(/[,;](?![^<]*>)/).map((x) => x.trim()).filter(Boolean);

/** Address field with suggestions for the word being typed (people you've had mail from). */
export function RecipientInput({ label, value, onChange, autoFocus, placeholder }: { label: string; value: string; onChange: (v: string) => void; autoFocus?: boolean; placeholder?: string }) {
  const [suggestions, setSuggestions] = useState<Array<{ label: string }>>([]);
  const [active, setActive] = useState(0);
  const current = value.split(/[,;]/).pop()?.trim() ?? "";
  useEffect(() => {
    if (current.length < 2 || current.includes("<")) return setSuggestions([]);
    const t = setTimeout(() => api.contacts(current).then((r) => { setSuggestions(r); setActive(0); }).catch(() => {}), 150);
    return () => clearTimeout(t);
  }, [current]);
  const pick = (label: string) => {
    const parts = splitList(value);
    parts.pop();
    onChange([...parts, label].join(", ") + ", ");
    setSuggestions([]);
  };
  return (
    <label className="cmp-field">
      <span className="cmp-label">{label}</span>
      <div className="cmp-input-wrap">
        <input
          value={value}
          autoFocus={autoFocus}
          placeholder={placeholder}
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => onChange(e.target.value)}
          onBlur={() => setTimeout(() => setSuggestions([]), 150)}
          onKeyDown={(e) => {
            if (!suggestions.length) return;
            if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => Math.min(a + 1, suggestions.length - 1)); }
            else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
            else if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); pick(suggestions[active]!.label); }
            else if (e.key === "Escape") { e.stopPropagation(); setSuggestions([]); }
          }}
        />
        {suggestions.length > 0 && (
          <ul className="cmp-suggest" role="listbox">
            {suggestions.map((s, i) => (
              <li key={s.label} role="option" aria-selected={i === active} className={i === active ? "on" : ""} onMouseDown={(e) => { e.preventDefault(); pick(s.label); }}>{s.label}</li>
            ))}
          </ul>
        )}
      </div>
    </label>
  );
}

export function Composer({ initial, accounts, error, onSend, onClose, onSaveDraft, onDiscard }: {
  initial: Draft;
  accounts: AccountTree[];
  error: string | null;
  onSend: (d: Draft) => void;
  /** Closing: `d` is the content to save to Drafts, or null if there's nothing new to save. */
  onClose: (d: Draft | null) => void;
  onSaveDraft: (d: Draft) => Promise<number | null>;
  onDiscard: (d: Draft) => void;
}) {
  const start = initial;
  const [draftId, setDraftId] = useState<number | undefined>(initial.draftId);
  const [saveState, setSaveState] = useState<string | null>(null);
  const [accountId, setAccountId] = useState(start.accountId);
  const [to, setTo] = useState(start.to.join(", "));
  const [cc, setCc] = useState(start.cc.join(", "));
  const [bcc, setBcc] = useState((start.bcc ?? []).join(", "));
  const [showCc, setShowCc] = useState(start.cc.length > 0 || (start.bcc ?? []).length > 0);
  const [subject, setSubject] = useState(start.subject);
  const [text, setText] = useState(start.text);
  const body = useRef<HTMLTextAreaElement>(null);

  const current = (): Draft => ({
    accountId, to: splitList(to), cc: splitList(cc), bcc: splitList(bcc), subject, text,
    replyTo: initial.replyTo, draftId, inReplyTo: initial.inReplyTo, references: initial.references,
  });
  // What was last saved (or opened), to know whether closing needs to save.
  const [savedSnapshot, setSavedSnapshot] = useState(() => JSON.stringify({ ...initial, draftId: undefined, bcc: initial.bcc ?? [] }));
  const snapshot = () => JSON.stringify({ ...current(), draftId: undefined, bcc: splitList(bcc) });
  const dirty = () => snapshot() !== savedSnapshot;
  const hasContent = () => !!(to.trim() || cc.trim() || bcc.trim() || subject.trim() || text.replace(/\n\nOn .* wrote:[\s\S]*$/, "").trim());
  const saveNow = async () => {
    setSaveState("Saving…");
    const id = await onSaveDraft(current());
    if (id) {
      setDraftId(id);
      setSavedSnapshot(snapshot());
      setSaveState("Saved to Drafts");
    } else setSaveState("Couldn't save");
  };
  const close = () => onClose(dirty() && hasContent() ? current() : null);

  // Replies: cursor at the top, above the quoted original.
  useEffect(() => {
    if (initial.replyTo && body.current && !initial.draftId) {
      body.current.focus();
      body.current.setSelectionRange(0, 0);
      body.current.scrollTop = 0;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const discard = () => onDiscard(current());
  const send = () => onSend(current());
  const from = accounts.find((a) => a.id === accountId);
  const title = initial.replyTo ? (initial.replyTo.mode === "forward" ? "Forward" : initial.replyTo.mode === "replyAll" ? "Reply all" : "Reply") : initial.draftId ? "Draft" : "New message";

  return (
    <div className="modal-backdrop cmp-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <form
        className="composer"
        role="dialog"
        aria-label={title}
        onSubmit={(e) => { e.preventDefault(); send(); }}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === "Enter") { e.preventDefault(); send(); }
          else if (e.key === "Escape") { e.preventDefault(); close(); }
        }}
      >
        <header className="cmp-head">
          <strong className="grow">{title}</strong>
          <button type="button" className="icon-btn" onClick={close} aria-label="Close (saves to Drafts)" title="Close (saves to Drafts)"><IconClose /></button>
        </header>
        <label className="cmp-field">
          <span className="cmp-label">From</span>
          <span className="dot" style={{ background: from ? accountColour(from.id, from.colour) : "transparent" }} />
          <select value={accountId} onChange={(e) => setAccountId(Number(e.target.value))}>
            {accounts.map((a) => {
              const { label, email } = splitAccountName(a.name, a.email);
              return <option key={a.id} value={a.id}>{email || a.email} {label ? `(${label})` : ""}</option>;
            })}
          </select>
        </label>
        <div className="cmp-row">
          <RecipientInput label="To" value={to} onChange={setTo} autoFocus={!initial.replyTo || initial.replyTo.mode === "forward"} />
          {!showCc && <button type="button" className="link cmp-cc-toggle" onClick={() => setShowCc(true)}>Cc/Bcc</button>}
        </div>
        {showCc && (
          <>
            <RecipientInput label="Cc" value={cc} onChange={setCc} />
            <RecipientInput label="Bcc" value={bcc} onChange={setBcc} />
          </>
        )}
        <label className="cmp-field">
          <span className="cmp-label">Subject</span>
          <input value={subject} onChange={(e) => setSubject(e.target.value)} />
        </label>
        <textarea ref={body} className="cmp-body" value={text} onChange={(e) => setText(e.target.value)} placeholder="Write your message…" />
        {error && <div className="banner error cmp-error">{error}</div>}
        <footer className="cmp-foot">
          <button type="submit" className="btn primary">Send</button>
          <button type="button" className="btn small" onClick={saveNow}>Save draft</button>
          <span className="muted small grow">{saveState ?? "⌘/Ctrl + Enter to send"}</span>
          <button type="button" className="btn ghost small" onClick={discard}>{draftId ? "Delete draft" : "Discard"}</button>
        </footer>
      </form>
    </div>
  );
}
