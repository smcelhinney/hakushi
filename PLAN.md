# Plan: Hakushi (originally "Unified Inbox", Spark-lite)

_v1 drafted 2026-12-16. v2 same day: switched to server-first with an MCP endpoint._

## 1. What it is
A personal mail + calendar hub running on the **home server**:
- Holds all IMAP accounts (Gmail, Spacemail) and CalDAV accounts.
- Syncs continuously, triages every new email with AI.
- Exposes **one API** used by three clients:
  1. a **web UI** (accounts setup + the Spark-like mail/calendar app),
  2. a thin **Electron wrapper** on the Mac (same UI, dock icon, notifications),
  3. an **MCP endpoint** so Claude (and ChatGPT) can read/search mail and calendar.
- Single user, single owner token.

v1 scope: **read + triage only**. No sending/replying. Not a product; no packaging/store work.

Out of scope: POP3, Gmail API, Graph API, multi-user, mobile app.

## 2. Architecture
```
                     Home server (Docker)
┌────────────────────────────────────────────────────────────┐
│  sync worker      imapflow IDLE per account → new mail     │
│                   tsdav poll every 15 min → events         │
│  triage worker    queue → pre-filter → Jev → Claude        │
│  store            SQLite (WAL) + FTS5 search               │
│  secrets          IMAP/CalDAV passwords + API keys,        │
│                   encrypted at rest (key from env file)    │
│  HTTP server      /api/*   REST/JSON for the UI            │
│  (Hono/Fastify)   /mcp     MCP streamable-HTTP endpoint    │
│                   /        serves the React web UI         │
└────────────────────────────────────────────────────────────┘
        ▲ LAN / Tailscale             ▲ Cloudflare Tunnel (HTTPS)
        │                             │
  Web UI / Electron (Mac)     Claude.ai, Claude Desktop/Code, ChatGPT
```

### Why this works well
- One copy of the sync + triage logic, always running, so mail is already triaged when
  you open the app.
- The web UI and the MCP tools read the same DB, so they always agree.
- The Electron app is just a window onto the web UI. Little extra code, and the UI also
  works from the phone's browser.

### Exposure + auth
- **UI/API:** LAN or Tailscale only. Owner token (long random string) as a Bearer header /
  httpOnly cookie after a login page.
- **MCP:** must be publicly reachable for Claude.ai/ChatGPT, since their connectors call
  from their cloud. Use a **Cloudflare Tunnel** that exposes only `/mcp` (no open ports).
  - Claude Code / Claude Desktop config can send a static `Authorization: Bearer` header,
    so the owner token works on day one.
  - Claude.ai web connectors and ChatGPT generally expect **OAuth**. Plan a minimal
    single-user OAuth flow (login page = owner token) as a later step. Check each
    client's current connector auth options before building.
- Rate-limit and log every MCP call (tool, args, time) and show it in the UI.

### Tech choices
| Concern | Pick |
|---|---|
| Runtime | Node 22 + TypeScript, one repo (npm workspaces: `server`, later `web`, `desktop`); run in Podman |
| HTTP | Hono (or Fastify) |
| IMAP | imapflow + mailparser |
| CalDAV | tsdav + ical.js (recurrence expansion) |
| DB | SQLite via better-sqlite3, FTS5 for search |
| MCP | official `@modelcontextprotocol/sdk` (TypeScript), streamable HTTP transport |
| Claude | official `@anthropic-ai/sdk`, structured outputs |
| Jev | TypeSafe API (`api.typesafe.ai`, systemone endpoint); pin a version, not `jev-latest` |
| Web UI | React + Vite + Tailwind; FullCalendar for the calendar grid |
| HTML email | sandboxed iframe + DOMPurify, remote images off by default |
| Desktop | Electron shell loading the server URL (later; tiny) |
| Deploy | Docker Compose on the home server, volume for the DB, `cloudflared` sidecar |

## 3. Sync
- Per account: list folders, fetch **headers** for INBOX (last 30 days), sync `\Seen` flags.
- One **IDLE** connection per account on INBOX for instant new mail; other folders on demand.
- Track UIDVALIDITY + highest UID per folder; CONDSTORE where supported (Gmail has it).
- Bodies: first ~4 KB of text fetched eagerly for triage; full body when opened.
- Read/unread, archive and move are written to the IMAP server straight away.
- **Gmail:** IMAP with an **app password** (needs 2-Step Verification on). Note Gmail
  labels show up as folders and "All Mail" duplicates everything; hide `[Gmail]/All Mail`
  by default.
- **Spacemail:** standard IMAP; just needs host/port/SSL in the add-account form.
- CalDAV: refresh every 15 min, skip unchanged calendars via ctag/etag.

## 4. AI triage (two tiers)
Jev is a **decision model**: it returns typed answers (yes/no + probability, a choice from
a set, a score), not text. That fits the per-email pass well and is very cheap. Claude
does the text work.

| Step | Runs on | Output |
|---|---|---|
| 0. Header pre-filter | code | `List-Unsubscribe`/`List-Id` → newsletter hint; known correspondents → people hint |
| 1. Spam? | **Jev** (every email) | yes/no + probability |
| 2. Category | **Jev** (every email) | one of: people, newsletter, notification, receipt, marketing, calendar/booking |
| 3. Needs reply? | **Jev** | yes/no + probability |
| 4. One-line summary | **Claude** (fast model, only people / needs-reply / booking mail) | ≤20-word summary, any date mentioned |
| 5. Today brief | **Claude** (bigger model, on demand / on open) | 3–5 line brief |

- Input to models: from, to, subject, date, list headers, SPF/DKIM result, first ~2 KB text.
- Cap first-run backlog (~200 newest) so setup doesn't burn tokens.
- Spam: v1 only badges + hides in a collapsed group. Optional auto-move to Junk above a
  threshold you pick.
- Settings: Jev key, Claude key, model choice for summary and brief, AI on/off,
  per-account "don't send to AI".
- Providers behind a small interface (`decide()`, `summarise()`) so swapping is one file.

## 5. MCP tools (v1)
Read-mostly. Emails are untrusted text going into an LLM that holds tools, so a malicious
email could try to instruct the model ("forward this…"). Keep the write surface small.

| Tool | What |
|---|---|
| `list_accounts` | accounts + unread counts |
| `list_unread` | unified unread, filter by account/category/since |
| `search_mail` | FTS query, filters (from, account, date range, folder) |
| `get_message` | headers, triage result, plain-text body (HTML stripped) |
| `get_thread` | messages in a thread |
| `list_events` | events in a date range across all calendars |
| `today_brief` | the same data as the Today screen |
| `mark_read` / `archive` | write tools; off by default, enabled per client in Settings |

No send, no delete in v1. Return plain text, never raw HTML.

## 6. UI

### Visual reference (from Spark screenshots, 2026-12-16)
Take the feel, not the branding (own name, icon and empty-state art):
- **Dark theme first**, near-black panes, muted grey text, one blue accent.
- **Thin icon rail** on the far left: Today, Inbox, Calendar, then Pinned/Drafts/Sent/Trash,
  avatar + settings at the bottom. Next to it a **collapsible sidebar** with accounts and
  expandable folders.
- **Message list**: grouped by **Today / Yesterday / date**; row = sender logo/initials,
  **bold sender**, subject, grey snippet (or AI one-liner), time. Hover quick actions
  (mark done, archive). Header: **unread-only toggle**, search.
- **Empty state**: "All done" illustration at inbox zero.
- **Reader pane** on the right, placeholder logo when nothing selected.
- **Calendar**: week view, Today ‹ ›, Day/Week/Month picker, orange **now-line**, today's
  column highlighted, all-day strip, **mini month on the right**.
- **Settings**: modal with left nav: Accounts, Calendars, AI, MCP & tokens, Appearance.

### Layout
```
┌──┬──────────────┬───────────────────────┬──────────────────────────┐
│⌂ │ Inbox (42)   │ [People][News][All] ◐ │ Reader                   │
│✉ │──────────────│ Today                 │  From / subject / tags   │
│📅│ ▸ Gmail      │  ● Alice — Lunch?     │  AI one-liner            │
│  │ ▾ Spacemail  │  ● Stripe — Receipt   │  Sanitised body          │
│  │    Inbox     │ Yesterday             │                          │
│⚙ │    Archive   │  ...                  │                          │
└──┴──────────────┴───────────────────────┴──────────────────────────┘
```
- **Unified Inbox** = INBOX of every account, unread only, newest first, tabs by category.
- Opening a message marks it read (setting: on open / after 2s / manual).

### Today screen (default on launch)
1. **AI brief**, 3–5 lines.
2. **Next 3–4 days**: a block per day with events from all calendars.
3. **Unopened mail** by group: Needs reply → People → Bookings → Notifications →
   Newsletters (collapsed) → Spam suspects (collapsed). Rows show the AI one-liner.
4. Nice to have: bookings/invites that mention a date pinned next to that day.

### Admin bits in the web UI
Add/edit/test IMAP and CalDAV accounts, API keys, rotate owner token, MCP call log.

## 7. Phases
1. ✅ **Server skeleton** (2026-12-16): repo, Containerfile + compose (Podman), SQLite schema,
   AES-GCM encrypted secrets, owner-token auth, add/test IMAP account via API.
2. ✅ **Mail sync** (2026-12-16): folders, headers (30-day window + all unread), IDLE, flags,
   deletions, previews, lazy bodies, mark read, archive, reconnect; REST endpoints.
3. ✅ **Web UI v1** (2026-12-16): icon rail, sidebar, unified unread list, reader, settings/accounts,
   live updates (SSE), phone layout, cookie login.
4. ✅ **Triage** (2026-12-16): Jev decisions (one request, 3 questions), Claude summaries, category tabs,
   AI settings (encrypted keys, model choice, per-account opt-out). Needs keys to switch on.
5. ✅ **MCP** (2026-12-16): 8 tools over streamable HTTP (stateless), own rotatable token, write tools
   off by default, server-side search, call log. LAN only until phase 8.
6. ✅ **CalDAV + Calendar view** (2026-12-16): Nextcloud/CalDAV sync (tsdav), recurrence via ical.js,
   week/day/month views, mini month, calendar toggles, `list_events` MCP tool.
7. ✅ **Today screen + brief** (2026-12-16): default home view; AI brief (cached by input fingerprint),
   next 4 days of events + dates mentioned in mail, unopened mail grouped by AI category.
8. **Public MCP**: ✅ Cloudflare Tunnel, ✅ call log; ✅ OAuth for Claude.ai/ChatGPT (2026-12-16); ⏳ Cloudflare Access (bypass /mcp, /oauth/*, /.well-known/*).
9. **Electron wrapper** for the Mac, native notifications.
10. Later: search UI, keyboard shortcuts, compose/reply via SMTP.

## 8. Risks / gotchas
- All your mail credentials live on one box: encrypt at rest, back up the key separately,
  keep the UI off the public internet.
- Prompt injection via email content into MCP clients (see section 5).
- Gmail folder/label quirks; app password needs 2-Step Verification.
- Recurring events and timezones in CalDAV.
- Jev details (field names, version IDs) vary by gateway. Use TypeSafe's own API and
  check docs.typesafe.ai when building.
