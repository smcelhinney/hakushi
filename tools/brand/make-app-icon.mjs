// Render the desktop app icon (desktop/build/icon.png, 1024px on the macOS icon grid) from brand/hakushi-icon.svg.
// Run inside the screenshot image: podman run --rm -v "$PWD":/r:Z localhost/ui-shot node /r/tools/brand/make-app-icon.mjs
import { chromium } from "/shot/node_modules/playwright/index.mjs";
import { readFileSync } from "node:fs";
const svg = readFileSync("/r/brand/hakushi-icon.svg", "utf8").replace(/width="512" height="512"/, 'width="824" height="824" style="position:absolute;left:100px;top:92px;filter:drop-shadow(0 10px 14px rgba(0,0,0,.22))"');
const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1024, height: 1024 } });
await p.setContent(`<html><body style="margin:0;background:transparent">${svg}</body></html>`);
await p.screenshot({ path: "/r/desktop/build/icon.png", omitBackground: true, clip: { x: 0, y: 0, width: 1024, height: 1024 } });
await b.close();
