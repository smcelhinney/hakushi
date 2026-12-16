// Appearance: theme (Hakushi or Classic) and mode (follow the system, or force light/dark). Stored per browser.
export type ThemeName = "hakushi" | "classic";
export type ThemeMode = "system" | "light" | "dark";
export type Appearance = { name: ThemeName; mode: ThemeMode };

const KEY = "ui.appearance";
export const DEFAULT_APPEARANCE: Appearance = { name: "hakushi", mode: "system" };

export function loadAppearance(): Appearance {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<Appearance> | null;
    return {
      name: v?.name === "classic" ? "classic" : "hakushi",
      mode: v?.mode === "light" || v?.mode === "dark" ? v.mode : "system",
    };
  } catch {
    return DEFAULT_APPEARANCE;
  }
}

/** Set the attributes the stylesheet keys on. index.html runs the same logic before first paint. */
export function applyAppearance(a: Appearance) {
  const root = document.documentElement;
  if (a.name === "hakushi") delete root.dataset.themeName;
  else root.dataset.themeName = a.name;
  if (a.mode === "system") delete root.dataset.mode;
  else root.dataset.mode = a.mode;
  // Browser chrome colour follows the page ground.
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", getComputedStyle(root).getPropertyValue("--bg-list").trim() || "#F6F1E7");
}

export function saveAppearance(a: Appearance) {
  try {
    localStorage.setItem(KEY, JSON.stringify(a));
  } catch {
    /* storage blocked: applies for this visit only */
  }
  applyAppearance(a);
}
