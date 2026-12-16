// Outline the Hakushi logo from the real fonts (Zen Maru Gothic 700 kana, Outfit 500 wordmark) into SVG paths.
import opentype from "opentype.js";
import fs from "node:fs";
const dir = "node_modules/@fontsource";
const load = (f) => { const b = fs.readFileSync(f); return opentype.parse(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); };
const outfit = load(`${dir}/outfit/files/outfit-latin-500-normal.woff`);
const zenFiles = fs.readdirSync(`${dir}/zen-maru-gothic/files`).filter((f) => f.endsWith("-700-normal.woff")).map((f) => `${dir}/zen-maru-gothic/files/${f}`);
const zenCache = new Map();
function zenFor(ch) {
  for (const f of zenFiles) {
    let font = zenCache.get(f);
    if (!font) zenCache.set(f, (font = load(f)));
    const g = font.charToGlyph(ch);
    if (g && g.index !== 0 && g.unicode === ch.codePointAt(0)) return font;
  }
  throw new Error(`no glyph for ${ch}`);
}
const r = (n) => Math.round(n * 100) / 100;
/** One glyph centred in a cell (cx, cy) at `size`, by its outline's bounding box. */
function glyphCentered(ch, size, cx, cy) {
  const font = zenFor(ch);
  const p0 = font.getPath(ch, 0, 0, size);
  const b = p0.getBoundingBox();
  const dx = cx - (b.x1 + b.x2) / 2, dy = cy - (b.y1 + b.y2) / 2;
  return font.getPath(ch, dx, dy, size).toPathData(2);
}
/** The mark: a portrait sheet (stroke `sw`) with the kana stacked vertically. */
function mark({ w = 92, h = 124, sw = 4, rad = 8, size = 26, gap = 2, kana = "はくし" } = {}) {
  const chars = [...kana];
  const block = chars.length * size + (chars.length - 1) * gap;
  const top = (h - block) / 2;
  const glyphs = chars.map((c, i) => glyphCentered(c, size, w / 2, top + i * (size + gap) + size / 2)).join("");
  return { w, h, body: `<rect class="line" x="${sw / 2}" y="${sw / 2}" width="${w - sw}" height="${h - sw}" rx="${rad - sw / 2}" fill="none" stroke-width="${sw}"/><path class="ink" d="${glyphs}"/>` };
}
function wordmark(text = "hakushi", size = 84) {
  const p = outfit.getPath(text, 0, 0, size);
  const b = p.getBoundingBox();
  return { d: outfit.getPath(text, -b.x1, -b.y1, size).toPathData(2), w: b.x2 - b.x1, h: b.y2 - b.y1 };
}
const COLORS = { ink: "#1E1C1A", paper: "#F6F1E7" };
const svg = (w, h, inner, colour, extraStyle = "") =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${r(w)} ${r(h)}" width="${r(w)}" height="${r(h)}"><style>.ink{fill:${colour}}.line{stroke:${colour}}${extraStyle}</style>${inner}</svg>\n`;

const out = process.argv[2] ?? "out";
fs.mkdirSync(out, { recursive: true });
const m = mark();
const wm = wordmark();
for (const [suffix, colour] of [["", COLORS.ink], ["-paper", COLORS.paper]]) {
  fs.writeFileSync(`${out}/hakushi-mark${suffix}.svg`, svg(m.w, m.h, m.body, colour));
  // Lockup: mark, 24px gap, wordmark centred on the mark (as the design sheet).
  const gap = 24, W = m.w + gap + wm.w, H = m.h;
  const wy = (H - wm.h) / 2;
  fs.writeFileSync(`${out}/hakushi-lockup${suffix}.svg`, svg(W, H, `${m.body}<path class="ink" transform="translate(${r(m.w + gap)} ${r(wy)})" d="${wm.d}"/>`, colour));
}
// App icon: paper tile, ink mark at 75% of the tile height.
{
  const S = 512, im = mark({ w: 92, h: 124 }), scale = (S * 0.75) / im.h;
  const ox = (S - im.w * scale) / 2, oy = (S - im.h * scale) / 2;
  fs.writeFileSync(`${out}/hakushi-icon.svg`, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${S} ${S}" width="${S}" height="${S}"><style>.ink{fill:${COLORS.ink}}.line{stroke:${COLORS.ink}}</style><rect width="${S}" height="${S}" rx="${S * 0.25}" fill="${COLORS.paper}"/><g transform="translate(${r(ox)} ${r(oy)}) scale(${r(scale)})">${im.body}</g></svg>\n`);
}
// The meaning sheet for the website: 白紙 set vertically on a smaller sheet (ink + paper).
{
  const k = mark({ w: 60, h: 82, sw: 3, rad: 6, size: 24, gap: 4, kana: "白紙" });
  fs.writeFileSync(`${out}/hakushi-kanji.svg`, svg(k.w, k.h, k.body, COLORS.ink));
  fs.writeFileSync(`${out}/hakushi-kanji-paper.svg`, svg(k.w, k.h, k.body, COLORS.paper));
}
// Favicon: a small sheet with は, adapting to the browser's light/dark tab bar.
{
  const f = mark({ w: 24, h: 32, sw: 2.5, rad: 4, size: 15, gap: 0, kana: "は" });
  fs.writeFileSync(`${out}/favicon.svg`, svg(f.w, f.h, f.body, COLORS.ink, `@media (prefers-color-scheme:dark){.ink{fill:${COLORS.paper}}.line{stroke:${COLORS.paper}}}`));
}
console.log(fs.readdirSync(out).map((f) => `${f} ${fs.statSync(`${out}/${f}`).size}B`).join("\n"));
