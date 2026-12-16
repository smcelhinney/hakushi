// Appearance: theme (Hakushi or Classic), light/dark mode, and custom tokens (accent, palette, density, font).
// Everything is saved per browser. Custom colours are applied as inline CSS variables on <html>, on top of the theme.
import { deriveAccent, normHex } from "./color";

export type ThemeName = "hakushi" | "classic";
export type ThemeMode = "system" | "light" | "dark";
export type Scheme = "light" | "dark";
export type Density = "comfortable" | "compact";
export type FontChoice = "theme" | "outfit" | "system" | "atkinson";
/** Per-mode token overrides, e.g. { light: { "bg-list": "#ffffff" }, dark: {} }. */
export type Overrides = Record<Scheme, Record<string, string>>;

export type Appearance = {
  name: ThemeName;
  mode: ThemeMode;
  /** Chosen accent (#rrggbb), or null for the theme's own. Adjusted per mode for readability. */
  accent: string | null;
  density: Density;
  font: FontChoice;
  overrides: Overrides;
};

const KEY = "ui.appearance";
/** The resolved inline variables per mode, read by index.html before first paint. */
const RESOLVED_KEY = "ui.appearance.resolved";

export const DEFAULT_APPEARANCE: Appearance = { name: "hakushi", mode: "system", accent: null, density: "comfortable", font: "theme", overrides: { light: {}, dark: {} } };

/** Tokens people can recolour, grouped for the editor. Accent tokens are derived from the accent choice instead. */
export const EDITABLE_TOKENS: Array<{ group: string; tokens: Array<{ name: string; label: string }> }> = [
  {
    group: "Surfaces",
    tokens: [
      { name: "bg-rail", label: "Icon rail" },
      { name: "bg-sidebar", label: "Sidebar" },
      { name: "bg-list", label: "Message list and page" },
      { name: "bg-reader", label: "Reader and dialogs" },
      { name: "bg-elev", label: "Inputs and menus" },
      { name: "bg-hover", label: "Hover" },
      { name: "bg-selected", label: "Selected row" },
      { name: "border", label: "Lines" },
    ],
  },
  {
    group: "Text",
    tokens: [
      { name: "text", label: "Text" },
      { name: "text-dim", label: "Secondary text" },
      { name: "muted", label: "Captions and times" },
    ],
  },
  {
    group: "Buttons and status",
    tokens: [
      { name: "primary", label: "Primary button" },
      { name: "on-primary", label: "Primary button text" },
      { name: "danger", label: "Errors and spam" },
      { name: "ok", label: "Success" },
      { name: "warn", label: "Warnings" },
      { name: "info", label: "Info badges" },
    ],
  },
];
const EDITABLE = new Set(EDITABLE_TOKENS.flatMap((g) => g.tokens.map((t) => t.name)));
const ACCENT_TOKENS = ["accent", "accent-strong", "accent-soft", "on-accent"];
const ALL_CUSTOM = [...EDITABLE, ...ACCENT_TOKENS, "font"];

export const FONTS: Record<Exclude<FontChoice, "theme">, string> = {
  outfit: '"Outfit", system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif',
  system: '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Inter, Roboto, Helvetica, Arial, sans-serif',
  atkinson: '"Atkinson Hyperlegible", system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif',
};

const cleanOverrides = (o: unknown): Overrides => {
  const out: Overrides = { light: {}, dark: {} };
  if (!o || typeof o !== "object") return out;
  for (const scheme of ["light", "dark"] as const) {
    const m = (o as Record<string, unknown>)[scheme];
    if (!m || typeof m !== "object") continue;
    for (const [k, v] of Object.entries(m as Record<string, unknown>)) {
      const hex = typeof v === "string" ? normHex(v) : null;
      if (EDITABLE.has(k) && hex) out[scheme][k] = hex;
    }
  }
  return out;
};

export function loadAppearance(): Appearance {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<Appearance> | null;
    return {
      name: v?.name === "classic" ? "classic" : "hakushi",
      mode: v?.mode === "light" || v?.mode === "dark" ? v.mode : "system",
      accent: typeof v?.accent === "string" ? normHex(v.accent) : null,
      density: v?.density === "compact" ? "compact" : "comfortable",
      font: v?.font === "outfit" || v?.font === "system" || v?.font === "atkinson" ? v.font : "theme",
      overrides: cleanOverrides(v?.overrides),
    };
  } catch {
    return DEFAULT_APPEARANCE;
  }
}

export const isCustomised = (a: Appearance) =>
  !!a.accent || a.density !== "comfortable" || a.font !== "theme" || Object.keys(a.overrides.light).length > 0 || Object.keys(a.overrides.dark).length > 0;

const prefersDark = () => typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches;
export const effectiveScheme = (a: Appearance): Scheme => (a.mode === "system" ? (prefersDark() ? "dark" : "light") : a.mode);

/** What the accent check found for the current mode (shown under the accent picker). */
export let lastAccentAdjusted = false;

/** Set the attributes and variables the stylesheet keys on. index.html applies the saved result before first paint. */
export function applyAppearance(a: Appearance) {
  const root = document.documentElement;
  if (a.name === "hakushi") delete root.dataset.themeName;
  else root.dataset.themeName = a.name;
  if (a.mode === "system") delete root.dataset.mode;
  else root.dataset.mode = a.mode;
  if (a.density === "compact") root.dataset.density = "compact";
  else delete root.dataset.density;

  // Start from the plain theme, then layer this mode's overrides and the derived accent on top.
  for (const t of ALL_CUSTOM) root.style.removeProperty(`--${t}`);
  const scheme = effectiveScheme(a);
  const vars: Record<string, string> = { ...a.overrides[scheme] };
  for (const [k, v] of Object.entries(vars)) root.style.setProperty(`--${k}`, v);
  lastAccentAdjusted = false;
  if (a.accent) {
    const ground = getComputedStyle(root).getPropertyValue("--bg-list").trim();
    const d = deriveAccent(a.accent, normHex(ground) ?? (scheme === "dark" ? "#1e1c1a" : "#f6f1e7"));
    Object.assign(vars, { accent: d.accent, "accent-strong": d.strong, "accent-soft": d.soft, "on-accent": d.onAccent });
    lastAccentAdjusted = d.adjusted;
  }
  if (a.font !== "theme") vars.font = FONTS[a.font];
  for (const [k, v] of Object.entries(vars)) root.style.setProperty(`--${k}`, v);

  // Remember the result per mode so the next page load paints it straight away.
  try {
    const resolved = JSON.parse(localStorage.getItem(RESOLVED_KEY) ?? "{}") as Partial<Record<Scheme, Record<string, string>>>;
    resolved[scheme] = vars;
    if (!isCustomised(a)) localStorage.removeItem(RESOLVED_KEY);
    else localStorage.setItem(RESOLVED_KEY, JSON.stringify(resolved));
  } catch {
    /* storage blocked */
  }
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", getComputedStyle(root).getPropertyValue("--bg-list").trim() || "#F6F1E7");
}

export function saveAppearance(a: Appearance) {
  try {
    localStorage.setItem(KEY, JSON.stringify(a));
    localStorage.removeItem(RESOLVED_KEY); // recomputed below for this mode, later for the other
  } catch {
    /* storage blocked: applies for this visit only */
  }
  applyAppearance(a);
}

/** Re-apply when the system switches light/dark (custom colours differ per mode). Call once at start-up. */
export function watchSystemScheme() {
  if (typeof matchMedia !== "function") return;
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => applyAppearance(loadAppearance()));
}

// ---------- import / export (the design system's tokens.json shape) ----------

export type ThemeFile = {
  name: string;
  basedOn: ThemeName;
  accent: string | null;
  density: Density;
  font: FontChoice;
  color: { themes: Array<{ id: Scheme; name: string }>; tokens: Array<{ name: string; value: Partial<Record<Scheme, string>> }> };
};

export function exportTheme(a: Appearance): string {
  const names = [...new Set([...Object.keys(a.overrides.light), ...Object.keys(a.overrides.dark)])];
  const file: ThemeFile = {
    name: "My Hakushi theme",
    basedOn: a.name,
    accent: a.accent,
    density: a.density,
    font: a.font,
    color: {
      themes: [{ id: "light", name: "Light" }, { id: "dark", name: "Dark" }],
      tokens: names.map((name) => ({ name, value: { ...(a.overrides.light[name] ? { light: a.overrides.light[name] } : {}), ...(a.overrides.dark[name] ? { dark: a.overrides.dark[name] } : {}) } })),
    },
  };
  return JSON.stringify(file, null, 2);
}

/**
 * Read a theme file: one exported here, or a design system's tokens.json (unknown tokens are ignored, and its
 * `accent` token becomes the accent). Returns the new appearance, or an error message.
 */
export function importTheme(text: string, current: Appearance): { appearance: Appearance; applied: number } | { error: string } {
  let data: Partial<ThemeFile> & { color?: { tokens?: Array<{ name?: unknown; value?: unknown }> } };
  try {
    data = JSON.parse(text);
  } catch {
    return { error: "That isn't valid JSON." };
  }
  const tokens = Array.isArray(data?.color?.tokens) ? data.color!.tokens! : null;
  if (!tokens) return { error: "No colour tokens found. Expected a color.tokens list, as in an exported theme or tokens.json." };
  const overrides: Overrides = { light: {}, dark: {} };
  let accent: string | null = typeof data.accent === "string" ? normHex(data.accent) : null;
  let applied = 0;
  for (const t of tokens) {
    if (typeof t?.name !== "string") continue;
    const value = typeof t.value === "string" ? { light: t.value } : (t.value as Partial<Record<Scheme, unknown>> | undefined);
    if (!value || typeof value !== "object") continue;
    if (t.name === "accent" && !accent && typeof value.light === "string") {
      accent = normHex(value.light);
      if (accent) applied++;
      continue;
    }
    if (!EDITABLE.has(t.name)) continue;
    for (const scheme of ["light", "dark"] as const) {
      const hex = typeof value[scheme] === "string" ? normHex(value[scheme] as string) : null;
      if (hex) {
        overrides[scheme][t.name] = hex;
        applied++;
      }
    }
  }
  if (!applied) return { error: "None of those tokens can be applied here. Use #rrggbb colours for tokens such as bg-list, text or accent." };
  return {
    applied,
    appearance: {
      ...current,
      name: data.basedOn === "classic" || data.basedOn === "hakushi" ? data.basedOn : current.name,
      accent,
      density: data.density === "compact" || data.density === "comfortable" ? data.density : current.density,
      font: data.font === "outfit" || data.font === "system" || data.font === "atkinson" || data.font === "theme" ? data.font : current.font,
      overrides,
    },
  };
}
