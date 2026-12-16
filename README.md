# Unified Inbox

**Status:** Working and in daily use. Possible next steps: outgoing attachments, an Electron wrapper.

A small, self-hosted, Spark-style mail and calendar hub for one person.

One Node/TypeScript service on your own server holds your IMAP and CalDAV accounts, keeps them in sync,
triages new mail with AI and serves a fast web UI. The same server exposes an MCP endpoint (with OAuth),
so Claude, ChatGPT or Claude Code can read and search your mail and calendar and write drafts. Over MCP it can never send mail.

## Features
- **Unified inbox** across IMAP accounts (Gmail with an app password, or any IMAP provider), with live updates via IDLE.
- **Folders, search** (local cache, or on the mail servers), read/unread, archive, drag-and-drop to folders,
  multi-select (Shift/Cmd-click) with batch archive and move.
- **Compose, reply, reply-all, forward** over SMTP, with a 5-second undo. Drafts are local-first and mirrored to each account's Drafts folder.
- **AI triage** (optional, bring your own keys): a cheap decision model ([TypeSafe Jev](https://typesafe.ai)) for
  spam, category and needs-reply, and Claude for one-line summaries and a daily brief.
- **Home screen**: AI brief, the next few days of events, unopened mail grouped by category, and an optional daily photo.
- **Calendars** over CalDAV (Nextcloud, Radicale, …): week, day and month views, plus create, edit and delete (including recurring events).
- **Privacy bits**: remote images are blocked by default (with a per-sender-site allowlist), HTML mail is shown in a sandboxed iframe,
  and one-click List-Unsubscribe is supported.
- **MCP server**: list, search and read mail and threads, list events, create drafts, and optionally mark read or archive. Every call is logged.
- Credentials and API keys are encrypted at rest (AES-GCM) with a key that never leaves your `.env`.

Single user by design. There's one owner token, no accounts system and no telemetry.

## Running it
Everything runs in containers (Podman or Docker); no Node is needed on the host.
```
scripts/gen-secrets.sh > .env        # OWNER_TOKEN + SECRET_KEY (back up SECRET_KEY!)
scripts/deploy.sh                    # build + (re)start the container (data in ./data)
scripts/add-account.sh gmail you@gmail.com "Gmail"        # prompts for the app password
scripts/add-account.sh spacemail you@example.com "Work"   # or add accounts in Settings
podman logs -f unified-inbox         # watch sync
```
Then open **http://<server-ip>:8787** and sign in with `OWNER_TOKEN`.

- **SECRET_KEY**: back it up (e.g. in a password manager). Without it the stored passwords and keys can't be decrypted.
- **Public access** (needed for Claude.ai/ChatGPT connectors): put it behind a tunnel such as Cloudflare Tunnel. For a cloudflared
  container on the same host, copy `compose.override.example.yaml` to `compose.override.yaml` and set the network name.
  If you add Cloudflare Access in front, bypass `/mcp`, `/oauth/*` and `/.well-known/*`.
- **Auto-start**: the container uses `restart: always`. With rootless Podman, enable `podman-restart.service` for your user
  (plus `loginctl enable-linger`).
- **Backups**: the server snapshots the database daily to `data/backups/inbox-YYYY-MM-DD.db` and keeps 14.
  - To restore: run `podman compose down`, copy a backup over `data/inbox.db`, delete `data/inbox.db-wal` and `-shm`, then run `podman compose up -d`.
  - Backups hold only encrypted secrets, which are useless without SECRET_KEY.

Dev:
```
scripts/node.sh npm install
scripts/node.sh npm run build                     # web (Vite) + server (tsc)
scripts/node.sh npm test                          # unit tests
PUBLISH=1 scripts/node.sh npm run dev -w server   # dev server with reload
# Integration tests against throwaway Dovecot (IMAP), Mailpit (SMTP) and Radicale (CalDAV):
podman network create ui-test
podman run -d --name ui-dovecot --network ui-test -e USER_PASSWORD=pass docker.io/dovecot/dovecot:latest
#   Radicale needs a config dir with `config` (htpasswd auth, plain) and `users` ("alice:pass"); see test-int/caldav.test.ts
podman run -d --name ui-radicale --network ui-test -v <dir>:/config:ro,Z docker.io/tomsquest/docker-radicale:latest
podman run -d --name ui-mailpit --network ui-test -e MP_SMTP_AUTH_ACCEPT_ANY=1 -e MP_SMTP_AUTH_ALLOW_INSECURE=1 docker.io/axllent/mailpit:latest
NET=ui-test scripts/node.sh npm run test:imap -w server
podman rm -f ui-dovecot ui-radicale ui-mailpit
```

Screenshots of the running UI (dev tool, Playwright in a container):
```
podman build -t localhost/ui-shot tools/shot
podman run --rm --network host -e OWNER_TOKEN=... -v /some/dir:/out:Z -v ./tools/shot:/s:Z localhost/ui-shot node /s/shoot.mjs
```

Design notes and history: [PLAN.md](PLAN.md).

## API
All `/api/*` need `Authorization: Bearer $OWNER_TOKEN` or the UI session cookie (`POST /api/login {token}`;
cookie writes also need `X-UI: 1`). `GET /api/events` is a Server-Sent Events stream (`changed` events).

Accounts
- `GET /api/accounts`, `GET /api/accounts/:id`
- `POST /api/accounts/test`: `{preset:"gmail"|"spacemail" | imapHost/imapPort/imapSecure, email, password, username?}`
- `POST /api/accounts`: same + `name?`, `colour?`; tests login first, starts syncing
- `PATCH /api/accounts/:id` `{name?, colour?}` · `DELETE /api/accounts/:id`
- `POST /api/accounts/:id/sync`: sync now

Mail
- `GET /api/inbox?all=0|1&account=&limit=&before=`: unified INBOX, unread only by default, cursor paging (`next`)
- `GET /api/folders`: accounts → visible folders with unread/total + sync state
- `GET /api/folders/:id/messages?refresh=1&limit=&before=`: syncs that folder on first open
- `GET /api/messages/:id`: full message; body downloaded + cached on first open (`bodyHtml` is raw, must be sanitised by the UI)
- `POST /api/messages/:id/seen` `{seen}` · `POST /api/messages/:id/archive` · `POST /api/messages/:id/move` `{folderId}` (same account only, not Drafts; drag a row onto a sidebar folder) · `POST /api/messages/archive` `{ids[]}` (each account's archive; returns archived + failed per account) · `POST /api/messages/move` `{ids[], folderId}` (all from the folder's account)
- `GET /api/search?q=&scope=local|server&account=&limit=`: local = cached mail, every word must match sender/subject/preview/summary; server = searches the mail servers (Gmail All Mail with Gmail syntax; others Inbox/Archive/Sent)
- `GET /api/sync/status`
- `GET /api/messages/:id/draft?mode=reply|replyAll|forward` · `POST /api/send` `{accountId, to[], cc[], bcc[], subject, text, replyTo?{messageId, mode}}` (copy to Sent, flags original) · `GET /api/contacts?q=` · `POST /api/accounts/:id/smtp-test`
- Drafts (local-first: saved to SQLite instantly, mirrored to each account's Drafts folder in the background; drafts made in other apps are imported): `GET /api/drafts?refresh=0|1` (items carry `draftStatus` pending/synced/error) · `GET /api/drafts/:id` (to/cc/bcc/subject/text/threading) · `POST /api/drafts` `{accountId, to, cc, bcc, subject, text, replyTo?, inReplyTo?, references?, draftId? (replace)}` · `DELETE /api/drafts/:id`; `POST /api/send` accepts `draftId` (removed after sending)
- `POST /api/messages/:id/unsubscribe` (one-click, public https only) · `POST /api/messages/:id/unsubscribe/requested` · `GET/POST/DELETE /api/images/allowed`

Calendar
- `GET/POST /api/cal/accounts` `{preset:"nextcloud"|"other", serverUrl, username, password, name?}` (tests login first; Nextcloud gets `/remote.php/dav` appended) · `DELETE /api/cal/accounts/:id` · `POST /api/cal/accounts/test`
- `GET /api/cal/calendars` · `PATCH /api/cal/calendars/:id` `{visible?, colour?}`
- `GET /api/cal/events?start=&end=`: expanded occurrences (recurrence, exceptions, timezones) for visible calendars
- `POST /api/cal/sync`
- `POST /api/cal/events` `{calendarId, title, start, end, allDay?, location?, description?, repeat?}` · `PATCH /api/cal/events/:objectId` `{…fields, scope: all|this, recurrenceId?}` · `DELETE /api/cal/events/:objectId?scope=all|this&recurrenceId=` (If-Match; 412 if changed elsewhere)

Today
- `GET /api/today?start=<local midnight ISO>&tz=<IANA>&days=4`: events, unread mail by group (needs_reply/people/bookings/updates/newsletters/spam/other), dates mentioned in mail, cached brief + `briefStale`
- `POST /api/today/brief` `{start, tz, force?}`: write (or reuse) the AI brief; regenerates only when unread mail/events change
- `GET /api/today/background?date=YYYY-MM-DD`: the day's photo (Unsplash API with a key, else Lorem Picsum), cached per date
- `GET/PUT /api/settings/background` `{enabled?, query?, unsplashKey?}` (key write-only, encrypted)

MCP
- `POST /mcp`: MCP streamable HTTP (stateless, JSON). `Authorization: Bearer <OAuth access token | MCP token | owner token>`.
  Unauthenticated → 401 with `WWW-Authenticate: Bearer resource_metadata=".../.well-known/oauth-protected-resource/mcp"`.
- OAuth 2.1 for Claude.ai / ChatGPT connectors (single user): `/.well-known/oauth-protected-resource[/mcp]` (RFC 9728),
  `/.well-known/oauth-authorization-server` (RFC 8414), `POST /oauth/register` (DCR, RFC 7591), `/oauth/authorize`
  (consent page; sign in with the owner token), `POST /oauth/token` (authorization_code + PKCE S256, refresh_token with rotation
  and reuse detection). Access tokens 1 h, refresh 90 days, stored hashed. Connected apps: `GET /api/settings/mcp` → `clients`,
  `DELETE /api/settings/mcp/clients/:id`. Live check: `node tools/oauth-smoke.mjs <base> <owner token>`.
  Tools: list_accounts, list_unread, search_mail (on the mail servers), get_message, get_thread, inbox_overview,
  list_events, create_draft (saves to Drafts; never sends — there is no send tool), mark_read + archive (only if enabled in Settings → AI → MCP). Every call logged (`mcp_log`).
- `GET/PUT /api/settings/mcp` `{allowWrites}` · `POST/DELETE /api/settings/mcp/token` (token returned once, stored hashed)
- Claude Code: `claude mcp add --transport http unified-inbox http://<server-ip>:8787/mcp --header "Authorization: Bearer <token>"`
- Live smoke test: `node tools/mcp-smoke.mjs <url> <token> [query]` (read-only)

AI
- `GET /api/inbox?tab=all|people|reply|updates|newsletters|spam` (response includes `tabs` counts)
- `GET /api/settings/ai` · `PUT /api/settings/ai` `{enabled?, summaryModel?, spamThreshold?, excludedAccounts?, jevKey?, claudeKey?}` (keys write-only; `""` removes)
- `POST /api/settings/ai/test` · `POST /api/messages/:id/triage` (classify + summarise now, any folder)
