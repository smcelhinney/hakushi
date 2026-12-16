/** Inbox-zero illustration: a night sky over hills, drawn inline (no external art). */
export function EmptyState({ title, subtitle }: { title: string; subtitle: string }) {
  return (
    <div className="empty">
      <svg viewBox="0 0 200 200" width="168" height="168" aria-hidden>
        <defs>
          <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#1e3a8a" />
            <stop offset="1" stopColor="#0f172a" />
          </linearGradient>
          <clipPath id="disc"><circle cx="100" cy="100" r="92" /></clipPath>
        </defs>
        <circle cx="100" cy="100" r="92" fill="url(#sky)" />
        <g clipPath="url(#disc)">
          {[[40, 50], [70, 34], [128, 42], [156, 70], [60, 80], [110, 66], [142, 30], [30, 96]].map(([x, y], i) => (
            <circle key={i} cx={x} cy={y} r={i % 3 === 0 ? 1.8 : 1.1} fill="#e0e7ff" opacity={0.6 + (i % 4) * 0.1} />
          ))}
          <circle cx="136" cy="62" r="16" fill="#fde68a" />
          <circle cx="143" cy="56" r="14" fill="url(#sky)" />
          <path d="M0 150 Q50 112 100 140 T200 128 V200 H0z" fill="#1e293b" />
          <path d="M0 170 Q60 140 120 162 T200 158 V200 H0z" fill="#0b1220" />
          <path d="M84 148 l14 -26 l14 26z" fill="#f97316" />
          <path d="M98 122 l0 26" stroke="#7c2d12" strokeWidth="1.5" />
        </g>
      </svg>
      <h2>{title}</h2>
      <p>{subtitle}</p>
    </div>
  );
}
