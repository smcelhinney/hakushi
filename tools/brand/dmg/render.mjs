// Render the macOS installer (DMG) window background: desktop/build/background.png and background@2x.png.
// The art is Hiroshige's "The Sea off Satta in Suruga Province" (1858), public domain. Download the scan first:
//   curl -A "hakushi-build" -o tools/brand/dmg/satta.jpg 'https://thumb.wikimedia.org/wikipedia/commons/thumb/e/e1/Utagawa_Hiroshige_The_Sea_off_Satta_in_Suruga_Province_%28Suruga_Satta_kaijo%29.jpeg/1920px-Utagawa_Hiroshige_The_Sea_off_Satta_in_Suruga_Province_%28Suruga_Satta_kaijo%29.jpeg'
// then, from the repo root: podman run --rm -v "$PWD":/r:Z localhost/ui-shot node /r/tools/brand/dmg/render.mjs
// Open background.html#mock in a browser to see it with the icons in place.
import { chromium } from "/shot/node_modules/playwright/index.mjs";
const b = await chromium.launch();
for (const [scale, name] of [[1, "background.png"], [2, "background@2x.png"]]) {
  const p = await b.newPage({ viewport: { width: 660, height: 400 }, deviceScaleFactor: scale });
  await p.goto("file:///r/tools/brand/dmg/background.html");
  await p.evaluate(() => document.fonts.ready);
  await p.waitForTimeout(300);
  await p.screenshot({ path: `/r/desktop/build/${name}`, clip: { x: 0, y: 0, width: 660, height: 400 } });
  await p.close();
}
await b.close();
