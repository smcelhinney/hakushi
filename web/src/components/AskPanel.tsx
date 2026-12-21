import { useEffect, useRef, useState } from "react";
import { askAboutMessage, type AskTurn, type MessageDetail } from "../api";
import { renderMarkdown } from "../lib/markdown";
import { IconClose, IconSend, IconSparkle } from "./Icons";

type Entry = {
  question: string;
  answer: string;
  /** Claude's content blocks, sent back unchanged with the next question. */
  content: unknown[] | null;
  status: "streaming" | "done" | "refused" | "stopped" | "error";
  note?: string;
};

/** Conversations per message, kept while the page is open. */
const chats = new Map<number, Entry[]>();

const SUGGESTIONS = ["Summarise this", "What do they need from me?", "Any dates or deadlines?"];

/** The conversation so far, as the API takes it: only answers that finished (refused or stopped ones are left out). */
export function turnsFor(entries: Entry[], question: string): AskTurn[] {
  const turns: AskTurn[] = [];
  for (const e of entries) {
    if (e.status !== "done" || !e.content) continue;
    turns.push({ role: "user", content: e.question }, { role: "assistant", content: e.content });
  }
  turns.push({ role: "user", content: question });
  return turns;
}

/** Ask AI: a side panel in the reader for questions about the open email. */
export function AskPanel({ message, open, onClose }: { message: MessageDetail; open: boolean; onClose: () => void }) {
  const id = message.id;
  const [entries, setEntries] = useState<Entry[]>(() => chats.get(id) ?? []);
  const entriesRef = useRef(entries);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  // Every change goes to the shared map too, so the conversation is still there when you come back to this email.
  const update = (fn: (es: Entry[]) => Entry[]) => {
    entriesRef.current = fn(entriesRef.current);
    chats.set(id, entriesRef.current);
    setEntries(entriesRef.current);
  };
  const patch = (i: number, p: Partial<Entry> | ((e: Entry) => Partial<Entry>)) =>
    update((es) => es.map((e, j) => (j === i ? { ...e, ...(typeof p === "function" ? p(e) : p) } : e)));

  // Moving to another email stops an answer that's still coming (it's kept as "Stopped").
  useEffect(() => () => abortRef.current?.abort(), []);
  useEffect(() => {
    if (open) inputRef.current?.focus({ preventScroll: true });
  }, [open]);
  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [entries]);

  const send = async (raw: string) => {
    const question = raw.trim();
    if (!question || busy) return;
    const turns = turnsFor(entriesRef.current, question);
    const i = entriesRef.current.length;
    update((es) => [...es, { question, answer: "", content: null, status: "streaming" }]);
    setInput("");
    setBusy(true);
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    try {
      await askAboutMessage(
        id,
        turns,
        (ev) => {
          if (ev.type === "text") patch(i, (e) => ({ answer: e.answer + ev.text }));
          else if (ev.type === "done")
            patch(i, ev.refused
              ? { status: "refused", note: "Claude declined to answer this." }
              : { status: "done", content: ev.content, note: ev.truncated ? "The answer was cut short." : undefined });
          else patch(i, { status: "error", note: ev.error });
        },
        ctrl.signal,
      );
      if (entriesRef.current[i]?.status === "streaming") patch(i, { status: "error", note: "The connection closed before the answer finished." });
    } catch (err) {
      patch(i, ctrl.signal.aborted ? { status: "stopped", note: "Stopped." } : { status: "error", note: (err as Error).message || "Something went wrong." });
    } finally {
      if (abortRef.current === ctrl) abortRef.current = null;
      setBusy(false);
    }
  };

  const clear = () => {
    abortRef.current?.abort();
    update(() => []);
  };

  return (
    <aside className={open ? "ask-panel open" : "ask-panel"} aria-label="Ask AI" aria-hidden={!open} inert={!open}>
      <div className="ask-inner">
        <header className="ask-head">
          <IconSparkle size={16} />
          <strong className="grow">Ask AI</strong>
          {entries.length > 0 && <button className="link small" onClick={clear}>Clear</button>}
          <button className="icon-btn small" onClick={onClose} title="Close (Esc)" aria-label="Close Ask AI"><IconClose size={16} /></button>
        </header>
        <div className="ask-list" ref={listRef} aria-live="polite">
          {entries.length === 0 ? (
            <div className="ask-empty">
              <p className="muted small">Ask anything about this email.</p>
              {SUGGESTIONS.map((s) => (
                <button key={s} className="ask-chip" onClick={() => void send(s)} disabled={busy}>{s}</button>
              ))}
            </div>
          ) : (
            entries.map((e, i) => (
              <div key={i} className="ask-turn">
                <div className="ask-q">{e.question}</div>
                <div className="ask-a">
                  {e.answer ? (
                    <div className="ask-md" dangerouslySetInnerHTML={{ __html: renderMarkdown(e.answer) }} />
                  ) : e.status === "streaming" ? (
                    <span className="ask-typing" aria-label="Thinking"><i /><i /><i /></span>
                  ) : null}
                  {e.note && <div className={e.status === "error" || e.status === "refused" ? "ask-note error" : "ask-note"}>{e.note}</div>}
                  {e.status === "done" && e.answer && (
                    <button className="link small ask-copy" onClick={() => void navigator.clipboard?.writeText(e.answer)}>Copy</button>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
        <form
          className="ask-form"
          onSubmit={(ev) => {
            ev.preventDefault();
            void send(input);
          }}
        >
          <textarea
            ref={inputRef}
            rows={1}
            value={input}
            maxLength={4000}
            placeholder="Ask about this email…"
            onChange={(ev) => setInput(ev.target.value)}
            onKeyDown={(ev) => {
              if (ev.key === "Enter" && !ev.shiftKey && !ev.nativeEvent.isComposing) {
                ev.preventDefault();
                void send(input);
              } else if (ev.key === "Escape") {
                ev.preventDefault();
                onClose();
              }
            }}
          />
          {busy ? (
            <button type="button" className="btn small" onClick={() => abortRef.current?.abort()}>Stop</button>
          ) : (
            <button type="submit" className="icon-btn ask-send" disabled={!input.trim()} title="Send (Enter)" aria-label="Send"><IconSend size={16} /></button>
          )}
        </form>
        <p className="ask-foot muted">Claude reads this email to answer. Answers can be wrong.</p>
      </div>
    </aside>
  );
}
