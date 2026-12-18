# Logo generator

`make-logo.mjs` outlines the Hakushi logo from the real fonts, so the SVGs in `brand/` render identically without
them: the kana are Zen Maru Gothic 700, the wordmark Outfit 500 (both SIL Open Font License).
```
cd tools/brand && npm init -y && npm install opentype.js@1.3.4 @fontsource/outfit@5.1.0 @fontsource/zen-maru-gothic@5.1.0
node make-logo.mjs ../../brand
```

`brand/png/hakushi-mark-400*.png` are 400×400 renders of the mark (ink or paper on transparent, and on a paper or ink square),
made by drawing the SVG in Chromium.
