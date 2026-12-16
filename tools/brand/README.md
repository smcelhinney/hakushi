# Logo generator

`make-logo.mjs` outlines the Hakushi logo from the real fonts, so the SVGs in `brand/` render identically without
them: the kana are Zen Maru Gothic 700, the wordmark Outfit 500 (both SIL Open Font License).
```
cd tools/brand && npm init -y && npm install opentype.js@1.3.4 @fontsource/outfit@5.1.0 @fontsource/zen-maru-gothic@5.1.0
node make-logo.mjs ../../brand
```
