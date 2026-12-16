# usehakushi.com

The project website: one static page (`public/`) served by a small Cloudflare Worker (`src/worker.js`) that redirects
`www` to the apex and adds security headers. No analytics, no cookies, no third-party requests; fonts are self-hosted.

- **Images**: `node scripts/images.mjs` (inside the Playwright image) turns `docs/screenshots` into WebP and renders
  the social card from `scripts/og.html`:
  `podman run --rm -v "$PWD/..":/repo:Z localhost/ui-shot node /repo/site/scripts/images.mjs`
- **Preview**: `npx wrangler@4 dev`
- **Deploy**: needs a Cloudflare API token (Workers Scripts edit, Workers Routes edit and DNS edit on the zone) in
  `CLOUDFLARE_API_TOKEN` and the account in `CLOUDFLARE_ACCOUNT_ID`; then `npx wrangler@4 deploy`.
