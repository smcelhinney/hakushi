/** Loading animation: the flap opens, a letter rises out, then it folds back. Pure SVG + CSS. */
export function LoadingEnvelope({ label = "Opening message…" }: { label?: string }) {
  return (
    <div className="loading-env" role="status" aria-live="polite">
      <svg viewBox="0 0 120 100" width="112" height="94" aria-hidden>
        <g transform="translate(0 8)">
          <rect className="env-back" x="10" y="32" width="100" height="56" rx="6" />
          <path className="env-flap-open" d="M10 32 L60 2 L110 32 Z" />
          <g className="env-letter">
            <rect x="22" y="36" width="76" height="50" rx="3" />
            <path d="M32 49h40M32 58h56M32 67h48" />
          </g>
          <path className="env-pocket" d="M10 34 L60 64 L110 34 V82 a6 6 0 0 1 -6 6 H16 a6 6 0 0 1 -6 -6 Z" />
          <path className="env-flap-closed" d="M10 32 L60 62 L110 32 Z" />
        </g>
      </svg>
      <div className="muted small">{label}</div>
    </div>
  );
}
