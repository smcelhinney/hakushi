# Contributing

Thanks for taking a look! Issues and pull requests are welcome. Some principles first:

- **Small and simple.** Spark is the reference for *feel*, not for feature count. A feature that adds settings, screens
  or dependencies needs to earn them.
- **Single user, self-hosted.** No accounts system, no telemetry, no hosted service.
- **MCP never sends mail.** No tool may send, reply or forward. A test enforces this; please don't work around it.
- **No real personal data** in code, tests, fixtures or screenshots. Tests use `example.com`/`.org`/`.net`; demo data
  (`tools/demo`) uses invented names and domains that don't resolve (check with `dig +short NS <domain>`).

## Project layout
```
server/   Node 22 + TypeScript: Hono HTTP server, IMAP sync (imapflow), SMTP (nodemailer), CalDAV (tsdav + ical.js),
          SQLite (better-sqlite3), AI triage, MCP server + OAuth
  src/      app.ts (routes), mail/, cal/, ai/, today/, mcp/, oauth/, db.ts (migrations)
  test/     unit tests (vitest)
  test-int/ integration tests against real IMAP/SMTP/CalDAV servers in containers
web/      React 19 + Vite, plain CSS (web/src/styles.css)
tools/    smoke tests, screenshot helpers, demo data (tools/demo)
docs/     user docs
PLAN.md   original design notes
```

## Dev setup
Everything runs in throwaway Node containers, so the host needs only Podman (or Docker; adjust the scripts).
```
scripts/node.sh npm install
scripts/node.sh npm run build                     # web (Vite) + server (tsc)
PUBLISH=1 scripts/node.sh npm run dev -w server   # dev server with reload on http://127.0.0.1:8787
```
Create a `.env` first (`scripts/gen-secrets.sh > .env`).

## Tests
```
scripts/node.sh npm test        # unit tests: fast, no network
```
Integration tests use real servers: Dovecot (IMAP), Mailpit (SMTP) and Radicale (CalDAV):
```
podman network create ui-test
podman run -d --name ui-dovecot --network ui-test -e USER_PASSWORD=pass docker.io/dovecot/dovecot:latest
podman run -d --name ui-mailpit --network ui-test -e MP_SMTP_AUTH_ACCEPT_ANY=1 -e MP_SMTP_AUTH_ALLOW_INSECURE=1 docker.io/axllent/mailpit:latest
#   Radicale needs a config dir with `config` (htpasswd auth, plain) and `users` ("alice:pass"); see test-int/caldav.test.ts
podman run -d --name ui-radicale --network ui-test -v <dir>:/config:ro,Z docker.io/tomsquest/docker-radicale:latest
NET=ui-test scripts/node.sh npm run test:imap -w server
podman rm -f ui-dovecot ui-radicale ui-mailpit
```
Please run both before opening a PR, and add tests for behaviour you change.

## Demo data and screenshots
`tools/demo/run.sh` starts a throwaway Dovecot, Radicale and app server with fictional accounts, mail and events.
It writes AI results straight into the database, so no AI service is called. Then it regenerates the README
screenshots in `docs/screenshots/`. It needs the app image (`podman compose build`) and the Playwright image
(`podman build -t localhost/ui-shot tools/shot`).
```
tools/demo/run.sh          # regenerate screenshots
KEEP=1 tools/demo/run.sh   # leave the demo running on http://127.0.0.1:18790 to click around
```

## Pull requests
- Keep PRs focused; describe the user-visible change and how you tested it.
- Match the existing style: TypeScript throughout, small modules, comments that explain *why*.
- UI changes: include a screenshot.
