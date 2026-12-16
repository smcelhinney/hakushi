// Colour maths for custom themes: contrast ratios (WCAG), mixing, and deriving a readable accent.
export type RGB = [number, number, number];

export function parseHex(value: string): RGB | null {
  const v = value.trim().replace(/^#/, "");
  const full = /^[0-9a-f]{3}$/i.test(v) ? [...v].map((c) => c + c).join("") : v;
  if (!/^[0-9a-f]{6}$/i.test(full)) return null;
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16)) as RGB;
}

export const toHex = ([r, g, b]: RGB) => `#${[r, g, b].map((n) => Math.round(Math.min(255, Math.max(0, n))).toString(16).padStart(2, "0")).join("")}`;

/** Normalise any #rgb/#rrggbb to lower-case #rrggbb, or null. */
export const normHex = (value: string) => {
  const rgb = parseHex(value);
  return rgb ? toHex(rgb) : null;
};

/** WCAG relative luminance. */
export function luminance([r, g, b]: RGB): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** WCAG contrast ratio between two colours (1–21). Unparseable colours count as 1. */
export function contrast(a: string, b: string): number {
  const x = parseHex(a), y = parseHex(b);
  if (!x || !y) return 1;
  const [hi, lo] = [luminance(x), luminance(y)].sort((p, q) => q - p) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** Mix `a` toward `b` by `t` (0 = a, 1 = b). */
export function mix(a: string, b: string, t: number): string {
  const x = parseHex(a) ?? [0, 0, 0], y = parseHex(b) ?? [0, 0, 0];
  return toHex(x.map((c, i) => c + (y[i]! - c) * t) as RGB);
}

export const isLight = (color: string) => luminance(parseHex(color) ?? [0, 0, 0]) > 0.35;

/** Darken (on light grounds) or lighten (on dark grounds) a colour until it reaches `target` contrast with the ground. */
export function ensureContrast(color: string, ground: string, target = 4.5): { color: string; adjusted: boolean } {
  const start = normHex(color) ?? "#000000";
  if (contrast(start, ground) >= target) return { color: start, adjusted: false };
  const toward = isLight(ground) ? "#000000" : "#ffffff";
  for (let t = 0.04; t <= 1; t += 0.04) {
    const c = mix(start, toward, t);
    if (contrast(c, ground) >= target) return { color: c, adjusted: true };
  }
  return { color: toward, adjusted: true };
}

export type DerivedAccent = { accent: string; strong: string; soft: string; onAccent: string; adjusted: boolean };

/**
 * Turn a chosen accent into the four accent tokens for one mode: the accent itself (adjusted to 4.5:1 against the
 * ground so it works as link/label text), a hover shade, a translucent tint, and the text colour to use on it.
 */
export function deriveAccent(chosen: string, ground: string, ink = "#1e1c1a"): DerivedAccent {
  const { color: accent, adjusted } = ensureContrast(chosen, ground);
  const light = isLight(ground);
  const strong = mix(accent, light ? "#000000" : "#ffffff", 0.15);
  const [r, g, b] = parseHex(accent)!;
  const soft = `rgba(${r}, ${g}, ${b}, ${light ? 0.1 : 0.16})`;
  const onAccent = contrast(accent, "#ffffff") >= contrast(accent, ink) ? "#ffffff" : ink;
  return { accent, strong, soft, onAccent, adjusted };
}
