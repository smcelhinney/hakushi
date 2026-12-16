import { describe, expect, it } from "vitest";
import { contrast, deriveAccent, ensureContrast, mix, normHex, parseHex } from "./color";

describe("colour maths", () => {
  it("parses and normalises hex", () => {
    expect(parseHex("#fff")).toEqual([255, 255, 255]);
    expect(normHex("#C2412D")).toBe("#c2412d");
    expect(parseHex("red")).toBeNull();
  });

  it("computes WCAG contrast", () => {
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 0);
    expect(contrast("#1E1C1A", "#F6F1E7")).toBeGreaterThan(14);
    expect(contrast("#6B655C", "#F6F1E7")).toBeGreaterThan(4.5); // Hakushi muted on paper
  });

  it("mixes", () => {
    expect(mix("#000000", "#ffffff", 0.5)).toBe("#808080");
  });

  it("darkens on light grounds and lightens on dark grounds until readable", () => {
    const onPaper = ensureContrast("#FACC15", "#F6F1E7"); // yellow on paper is unreadable
    expect(onPaper.adjusted).toBe(true);
    expect(contrast(onPaper.color, "#F6F1E7")).toBeGreaterThanOrEqual(4.5);
    const onInk = ensureContrast("#1D4ED8", "#1E1C1A"); // dark blue on ink
    expect(onInk.adjusted).toBe(true);
    expect(contrast(onInk.color, "#1E1C1A")).toBeGreaterThanOrEqual(4.5);
    expect(ensureContrast("#C2412D", "#F6F1E7")).toEqual({ color: "#c2412d", adjusted: false });
  });

  it("derives the accent tokens with readable text on the accent", () => {
    const light = deriveAccent("#4F46E5", "#F6F1E7");
    expect(light.onAccent).toBe("#ffffff");
    expect(light.soft).toBe("rgba(79, 70, 229, 0.1)");
    const dark = deriveAccent("#4F46E5", "#1E1C1A");
    expect(contrast(dark.accent, "#1E1C1A")).toBeGreaterThanOrEqual(4.5);
    expect(contrast(dark.accent, dark.onAccent)).toBeGreaterThanOrEqual(4.5);
  });
});
