import { useEffect, useState } from "react";
import { api, ApiError, type BlockAction, type BlockKind, type BlockPreview } from "../api";
import { IconClose } from "./Icons";

export type BlockRequest =
  | { kind: "single"; address: string; name: string | null; isNewsletter: boolean }
  | { kind: "many"; addresses: string[] };
export type BlockResult = { patterns: string[]; kinds: BlockKind[]; action: BlockAction; moved: number };

const ACTIONS: Array<{ id: BlockAction; label: string }> = [
  { id: "junk", label: "Move to Junk" },
  { id: "trash", label: "Move to Trash" },
  { id: "archive", label: "Archive" },
];
const domainOf = (a: string) => a.split("@")[1]?.toLowerCase() ?? "";

/** Block a sender (or several): where their mail goes, and whether to clear what's already there. Works across every account. */
export function BlockDialog({ request, onClose, onDone }: { request: BlockRequest; onClose: () => void; onDone: (r: BlockResult) => void }) {
  const single = request.kind === "single" ? request : null;
  const [scope, setScope] = useState<BlockKind>("address");
  const [action, setAction] = useState<BlockAction>("junk");
  const [moveExisting, setMoveExisting] = useState(true);
  const [preview, setPreview] = useState<BlockPreview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Count what's already in the inboxes (and validate) for the chosen scope.
  useEffect(() => {
    if (!single) return;
    let cancelled = false;
    setPreview(null);
    setPreviewError(null);
    api.blockPreview(scope === "address" ? single.address : domainOf(single.address), scope).then(
      (p) => !cancelled && setPreview(p),
      (e) => !cancelled && setPreviewError(e instanceof ApiError ? e.message : "Couldn't check this sender."),
    );
    return () => {
      cancelled = true;
    };
  }, [scope, single?.address]);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      if (single) {
        const r = await api.block({ sender: scope === "address" ? single.address : domainOf(single.address), kind: scope, action, moveExisting });
        onDone({ patterns: [r.entry.pattern], kinds: [r.entry.kind], action, moved: r.moved });
      } else if (request.kind === "many") {
        const r = await api.blockMany({ senders: request.addresses, action, moveExisting });
        onDone({ patterns: r.blocked, kinds: r.blocked.map(() => "address"), action, moved: r.moved });
      }
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Couldn't block. Try again.");
      setBusy(false);
    }
  };

  const title = single ? "Block sender" : `Block ${request.kind === "many" ? request.addresses.length : 0} senders`;
  const blockedByPreview = !!previewError; // own address/domain or invalid
  return (
    <div className="modal-backdrop light" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <form
        className="ev-editor block-dialog"
        role="dialog"
        aria-label={title}
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy && !blockedByPreview) void submit();
        }}
      >
        <header className="cmp-head">
          <strong className="grow">{title}</strong>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close" disabled={busy}><IconClose /></button>
        </header>
        <div className="ev-form">
          <p className="muted small">Applies to every account, to their mail in your inboxes and, when it goes to Trash or Archive, in Spam too. Hakushi moves it as it arrives, so another mail app may show it for a few seconds.</p>
          {single ? (
            <fieldset className="block-scope">
              <legend className="sr-only">What to block</legend>
              <label className="check">
                <input type="radio" name="scope" checked={scope === "address"} onChange={() => setScope("address")} />
                <span>Only <strong>{single.address}</strong></span>
              </label>
              <label className="check">
                <input type="radio" name="scope" checked={scope === "domain"} onChange={() => setScope("domain")} />
                <span>Everyone at <strong>{domainOf(single.address)}</strong></span>
              </label>
            </fieldset>
          ) : (
            <p className="small">{request.kind === "many" && request.addresses.join(", ")}</p>
          )}
          {preview?.sharedProvider && (
            <div className="banner warn-banner small">{preview.pattern} is a big shared provider: blocking it hides mail from everyone who uses it.</div>
          )}
          {previewError && <div className="form-error small">{previewError}</div>}
          <label className="ev-row">
            <span>Their mail</span>
            <select value={action} onChange={(e) => setAction(e.target.value as BlockAction)}>
              {ACTIONS.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
            </select>
          </label>
          <label className="check">
            <input type="checkbox" checked={moveExisting} onChange={(e) => setMoveExisting(e.target.checked)} />
            <span>
              Also move what's already there
              {single &&
                (preview ? (
                  <span className="muted"> ({preview.existing + (action === "junk" ? 0 : preview.existingJunk)} found{action !== "junk" && preview.existingJunk ? `, ${preview.existingJunk} in Spam` : ""})</span>
                ) : (
                  !previewError && <span className="muted"> (checking…)</span>
                ))}
            </span>
          </label>
          {single?.isNewsletter && (
            <p className="muted small">This looks like a newsletter. <strong>Unsubscribe</strong> asks the sender to stop; blocking only moves their mail away.</p>
          )}
          {error && <div className="form-error small">{error}</div>}
        </div>
        <footer className="cmp-foot">
          <span className="grow" />
          <button type="button" className="btn ghost" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" className="btn primary" disabled={busy || blockedByPreview}>{busy ? "Blocking…" : "Block"}</button>
        </footer>
      </form>
    </div>
  );
}
