import { useMemo, useState } from "react";
import { api, ApiError, attachmentUrl, type Attachment, type MessageDetail, type NotSpamResult, type Triage, type Unsubscribed } from "../api";
import { colourFor, fullDate, initials, splitAccountName, accountColour } from "../lib/format";
import { renderEmail } from "../lib/sanitize";
import { IconArchive, IconBack, IconBlock, IconClip, IconDownload, IconForward, IconImage, IconMail, IconReply, IconReplyAll, IconSparkle, LogoMark } from "./Icons";
import { LoadingEnvelope } from "./LoadingEnvelope";
import { AskPanel } from "./AskPanel";

type Props = {
  /** After "Not spam": lets the app update the list and show what happened. */
  onNotSpam?: (m: MessageDetail, r: NotSpamResult) => void;
  /** Opens the block-sender dialog for this message's sender. */
  onBlock?: (m: MessageDetail) => void;
  message: MessageDetail | null;
  loading: boolean;
  error: string | null;
  onBack: () => void;
  onArchive: () => void;
  onMarkUnread: () => void;
  onReply: (mode: "reply" | "replyAll" | "forward") => void;
  onComposeTo: (to: string, subject: string, text: string, accountId: number) => void;
  /** Show Ask AI: an Anthropic key is set and this account isn't excluded from AI. */
  canAsk?: boolean;
};

const CATEGORY_LABEL: Record<string, string> = {
  people: "Person", newsletter: "Newsletter", marketing: "Marketing", notification: "Notification", receipt: "Receipt", booking: "Booking",
};

function AiPanel({ message, onNotSpam }: { message: MessageDetail; onNotSpam?: Props["onNotSpam"] }) {
  const [triage, setTriage] = useState<{ id: number; t: Triage | null }>({ id: message.id, t: message.triage });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const t = triage.id === message.id ? triage.t : message.triage;
  const [clearing, setClearing] = useState(false);
  const notSpam = async () => {
    setClearing(true);
    setErr(null);
    try {
      const r = await api.notSpam(message.id);
      setTriage({ id: message.id, t: t ? { ...t, isSpam: false } : t });
      onNotSpam?.(message, r);
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : "Couldn't mark it as not spam");
    } finally {
      setClearing(false);
    }
  };
  const run = async () => {
    setBusy(true);
    setErr(null);
    try {
      setTriage({ id: message.id, t: await api.triage(message.id) });
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : "AI request failed");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="ai-summary">
      <IconSparkle size={15} className="ai-icon" />
      <div className="grow minw0">
        {t ? (
          <>
            {t.summary && <div>{t.summary}</div>}
            <div className="ai-tags">
              {t.category && <span className="badge">{CATEGORY_LABEL[t.category] ?? t.category}</span>}
              {t.isSpam && (
                <>
                  <span className="badge spam">Likely spam ({Math.round((t.spamProb ?? 0) * 100)}%)</span>
                  <button type="button" className="badge not-spam" onClick={() => void notSpam()} disabled={clearing} title="Not spam: trust this sender so their mail is never marked as spam">
                    {clearing ? "Saving…" : "Not spam"}
                  </button>
                </>
              )}
              {t.needsReply && <span className="badge reply">Needs reply</span>}
              {t.mentionedDate && <span className="badge">📅 {new Date(t.mentionedDate).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", ...(t.mentionedDate.length > 10 ? { hour: "2-digit", minute: "2-digit" } : {}) })}</span>}
            </div>
          </>
        ) : (
          <div className="muted">Not sorted by AI yet.</div>
        )}
        {err && <div className="err-text small">{err}</div>}
      </div>
      <button className="btn small" onClick={run} disabled={busy}>{busy ? "Thinking…" : t ? "Re-run" : "Run AI"}</button>
    </div>
  );
}

function UnsubscribeButton({ message, onComposeTo }: { message: MessageDetail; onComposeTo: Props["onComposeTo"] }) {
  const [state, setState] = useState<{ id: number; status: "idle" | "busy" | "done" | "failed"; note?: string }>({ id: message.id, status: "idle" });
  const [remembered, setRemembered] = useState<{ id: number; value: Unsubscribed | null }>({ id: message.id, value: message.unsubscribed });
  const u = message.unsubscribe;
  if (!u) return null;
  const s = state.id === message.id ? state : { id: message.id, status: "idle" as const };
  const past = remembered.id === message.id ? remembered.value : message.unsubscribed;
  const when = (v: Unsubscribed) => new Date(v.at.replace(" ", "T") + "Z").toLocaleDateString(undefined, { day: "numeric", month: "short" });
  const who = message.senderSite ?? message.from.address ?? "this sender";
  const click = async () => {
    if (u.oneClick) {
      if (!confirm(`Unsubscribe from ${who}?`)) return;
      setState({ id: message.id, status: "busy" });
      const r = await api.unsubscribe(message.id).catch((e) => ({ ok: false, error: e instanceof ApiError ? e.message : "failed", unsubscribed: undefined }));
      setState({ id: message.id, status: r.ok ? "done" : "failed", note: r.ok ? undefined : r.error });
      if (r.unsubscribed) setRemembered({ id: message.id, value: r.unsubscribed });
    } else if (u.https) {
      window.open(u.https, "_blank", "noopener,noreferrer");
      api.unsubscribeRequested(message.id, "web").then((r) => setRemembered({ id: message.id, value: r.unsubscribed }), () => {});
    } else if (u.mailto) {
      onComposeTo(u.mailto.to, u.mailto.subject, u.mailto.body, message.accountId);
      api.unsubscribeRequested(message.id, "email").then((r) => setRemembered({ id: message.id, value: r.unsubscribed }), () => {});
    }
  };
  if (past?.status === "done" || s.status === "done") {
    return <span className="unsub done small" title={past ? `One-click unsubscribe on ${when(past)}` : undefined}>Unsubscribed{past ? ` · ${when(past)}` : ""}</span>;
  }
  if (past?.status === "requested" && s.status !== "busy") {
    return (
      <span className="unsub-wrap">
        <span className="unsub requested small" title={past.method === "email" ? "An unsubscribe email was prepared" : "The unsubscribe page was opened"}>Unsubscribe requested · {when(past)}</span>
        <button className="link small" onClick={click}>Again</button>
      </span>
    );
  }
  return (
    <span className="unsub-wrap">
      <button
        className="btn small unsub"
        onClick={click}
        disabled={s.status === "busy"}
        title={u.oneClick ? "One-click unsubscribe" : u.https ? "Opens the sender's unsubscribe page" : "Prepares an unsubscribe email for you to send"}
      >
        {s.status === "busy" ? "Unsubscribing…" : "Unsubscribe"}
      </button>
      {s.status === "failed" && (
        <span className="err-text small">
          {s.note ?? "Didn't work."} {u.https && <a href={u.https} target="_blank" rel="noopener noreferrer">Open page</a>}
        </span>
      )}
    </span>
  );
}

export function Reader({ message, loading, error, onBack, onArchive, onMarkUnread, onReply, onComposeTo, onBlock, onNotSpam, canAsk = false }: Props) {
  // Stays open as you move between emails; each email has its own conversation.
  const [askOpen, setAskOpen] = useState(false);
  const showAsk = canAsk && askOpen;
  const [remoteFor, setRemoteFor] = useState<number | null>(null);
  // Sites allowed/blocked during this visit, so the banner updates without refetching the message.
  const [sitePref, setSitePref] = useState<Record<string, boolean>>({});
  const siteAllowed = message?.senderSite ? (sitePref[message.senderSite] ?? message.imagesAllowed) : false;
  const allowRemote = message !== null && (remoteFor === message.id || siteAllowed);
  const loadImages = () => {
    if (!message) return;
    setRemoteFor(message.id);
    if (message.senderSite) {
      setSitePref((p) => ({ ...p, [message.senderSite!]: true }));
      void api.allowImages(message.senderSite).catch(() => {});
    }
  };
  const stopImages = () => {
    if (!message?.senderSite) return;
    setRemoteFor(null);
    setSitePref((p) => ({ ...p, [message.senderSite!]: false }));
    void api.disallowImages(message.senderSite).catch(() => {});
  };
  const rendered = useMemo(
    () => (message ? renderEmail({ html: message.bodyHtml, text: message.bodyText }, allowRemote) : null),
    [message, allowRemote],
  );

  if (!message) {
    return (
      <section className="reader-pane placeholder" aria-label="Reader">
        {loading ? (
          <>
            <button className="icon-btn mobile-only reader-back-floating" onClick={onBack} aria-label="Back"><IconBack /></button>
            <LoadingEnvelope />
          </>
        ) : error ? (
          <div className="banner error">{error}</div>
        ) : (
          <div className="ghost-logo"><LogoMark size={88} /></div>
        )}
      </section>
    );
  }

  const { label, email } = splitAccountName(message.accountName, "");
  return (
    <section className="reader-pane split" aria-label="Reader">
      <div className="reader-main">
      <header className="reader-toolbar">
        <button className="icon-btn mobile-only" onClick={onBack} aria-label="Back">
          <IconBack />
        </button>
        <button className="icon-btn" onClick={() => onReply("reply")} title="Reply (r)" aria-label="Reply"><IconReply /></button>
        <button className="icon-btn" onClick={() => onReply("replyAll")} title="Reply all (a)" aria-label="Reply all"><IconReplyAll /></button>
        <button className="icon-btn" onClick={() => onReply("forward")} title="Forward (f)" aria-label="Forward"><IconForward /></button>
        <div className="grow" />
        {canAsk && (
          <button
            className={showAsk ? "icon-btn active" : "icon-btn"}
            onClick={() => setAskOpen((o) => !o)}
            title="Ask AI about this email"
            aria-label="Ask AI"
            aria-pressed={showAsk}
          >
            <IconSparkle />
          </button>
        )}
        {onBlock && message.from.address && (
          <button className="icon-btn" onClick={() => onBlock(message)} title="Block sender…" aria-label="Block sender">
            <IconBlock />
          </button>
        )}
        <button className="icon-btn" onClick={onMarkUnread} title="Mark unread (u)" aria-label="Mark unread">
          <IconMail />
        </button>
        <button className="icon-btn" onClick={onArchive} title="Archive (e)" aria-label="Archive">
          <IconArchive />
        </button>
      </header>
      <div className="reader-head">
        <h1 className="reader-subject">{message.subject || "(no subject)"}</h1>
        <div className="reader-meta">
          <div className="avatar large" style={{ background: colourFor(message.from.address) }}>
            {initials(message.from.name, message.from.address)}
          </div>
          <div className="grow minw0">
            <div className="ellipsis">
              <strong>{message.from.name || message.from.address}</strong>{" "}
              {message.from.name && <span className="muted small">&lt;{message.from.address}&gt;</span>}
            </div>
            <div className="muted small ellipsis">To: {message.to ?? "—"}</div>
            {message.cc && <div className="muted small ellipsis">Cc: {message.cc}</div>}
            {message.bcc && <div className="muted small ellipsis">Bcc: {message.bcc}</div>}
          </div>
          <div className="reader-date">
            <div className="muted small">{fullDate(message.date)}</div>
            <div className="reader-chips">
              <UnsubscribeButton message={message} onComposeTo={onComposeTo} />
              <div className="acct-chip">
                <span className="dot" style={{ background: accountColour(message.accountId, message.accountColour) }} />
                {email || label}
              </div>
            </div>
          </div>
        </div>
        <AiPanel key={message.id} message={message} onNotSpam={onNotSpam} />
        <Attachments message={message} />
        {rendered && rendered.blockedImages > 0 && !allowRemote && (
          <div className="banner info">
            <IconImage size={16} />
            <span className="grow">
              {rendered.blockedImages} remote image{rendered.blockedImages === 1 ? "" : "s"} blocked to protect your privacy.
              {message.senderSite && <span className="muted"> Loading them remembers {message.senderSite}.</span>}
            </span>
            <button className="btn small" onClick={loadImages}>Load images</button>
          </div>
        )}
        {siteAllowed && message.senderSite && (
          <div className="images-note muted small">
            <IconImage size={13} /> Images from {message.senderSite} load automatically. <button className="link small" onClick={stopImages}>Stop</button>
          </div>
        )}
      </div>
      <iframe
        key={`${message.id}-${allowRemote}`}
        className="email-frame"
        title="Email body"
        sandbox="allow-popups allow-popups-to-escape-sandbox"
        referrerPolicy="no-referrer"
        srcDoc={rendered?.srcdoc}
      />
      </div>
      {canAsk && <AskPanel key={message.id} message={message} open={showAsk} onClose={() => setAskOpen(false)} />}
    </section>
  );
}

const PREVIEWABLE = /^(image\/(png|jpeg|gif|webp|avif)|application\/pdf)$/;
const fileSize = (n: number) =>
  n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`;
const kindOf = (a: Attachment) => {
  if (a.mime === "application/pdf") return "PDF";
  const ext = /\.([a-z0-9]{1,5})$/i.exec(a.filename)?.[1];
  return (ext ?? a.mime.split("/")[1] ?? "file").toUpperCase().slice(0, 5);
};

/** The message's attachments: image thumbnails and file chips. Images and PDFs open in a new tab; everything downloads. */
function Attachments({ message }: { message: MessageDetail }) {
  const list = message.attachments ?? [];
  if (!list.length) return null;
  const total = list.reduce((n, a) => n + a.size, 0);
  return (
    <section className="attachments" aria-label="Attachments">
      <div className="attachments-head muted small">
        <IconClip size={13} /> {list.length} attachment{list.length === 1 ? "" : "s"} · {fileSize(total)}
      </div>
      <ul className="attachment-list">
        {list.map((a) => {
          const preview = PREVIEWABLE.test(a.mime);
          const isImage = a.mime.startsWith("image/") && preview;
          return (
            <li key={a.part} className="attachment">
              <a
                className="attachment-open"
                href={attachmentUrl(message.id, a.part, preview)}
                target={preview ? "_blank" : undefined}
                rel="noopener"
                download={preview ? undefined : a.filename}
                title={preview ? `Open ${a.filename}` : `Download ${a.filename}`}
              >
                {isImage ? (
                  <img className="attachment-thumb" src={attachmentUrl(message.id, a.part, true)} alt="" loading="lazy" />
                ) : (
                  <span className="attachment-kind" aria-hidden="true">{kindOf(a)}</span>
                )}
                <span className="attachment-text">
                  <span className="attachment-name ellipsis">{a.filename}</span>
                  <span className="muted small">{fileSize(a.size)}</span>
                </span>
              </a>
              <a className="icon-btn small attachment-dl" href={attachmentUrl(message.id, a.part)} download={a.filename} title={`Download ${a.filename}`} aria-label={`Download ${a.filename}`}>
                <IconDownload size={16} />
              </a>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
