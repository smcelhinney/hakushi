<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="brand/hakushi-lockup-paper.svg">
    <img src="brand/hakushi-lockup.svg" alt="Hakushi" height="72">
  </picture>
</h1>

**白紙 · hakushi**: a blank sheet, a clean slate. **[usehakushi.com](https://usehakushi.com)**

**Status:** Working and in daily use. Possible next steps: outgoing attachments.

A small, self-hosted, Spark-style mail and calendar hub for one person.

One Node/TypeScript service on your own server holds your IMAP and CalDAV accounts, keeps them in sync, triages new mail
with AI and serves a fast web UI. The same server is an MCP server (with OAuth), so Claude, ChatGPT or Claude Code can read
and search your mail and calendar, write drafts and add calendar events. It can never send mail.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/today-dark.jpg">
  <img src="docs/screenshots/today.jpg" alt="Home screen: AI brief, the next four days, unopened mail by category">
</picture>

## Screens

<table>
<tr>
<td width="50%"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/inbox-ai-summary-dark.png"><img src="docs/screenshots/inbox-ai-summary.png" alt="Unified inbox with an AI summary"></picture><br><sub><b>Unified inbox</b>: every account in one list, with AI category tabs and a one-line summary.</sub></td>
<td width="50%"><img src="docs/screenshots/inbox-spam.png" alt="A message marked likely spam"><br><sub><b>Spam</b> is badged with its likelihood, never silently moved.</sub></td>
</tr>
<tr>
<td><img src="docs/screenshots/inbox-unsubscribe.png" alt="A newsletter with the Unsubscribe button"><br><sub><b>One-click unsubscribe</b> and blocked remote images for newsletters.</sub></td>
<td><picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/calendar-week-dark.png"><img src="docs/screenshots/calendar-week.png" alt="Calendar week view"></picture><br><sub><b>Calendar</b>: CalDAV (Nextcloud, Radicale, …) in day, week and month views.</sub></td>
</tr>
<tr>
<td><img src="docs/screenshots/inbox-attachments.png" alt="A message with two image attachments"><br><sub><b>Attachments</b>: thumbnails, previews and downloads.</sub></td>
<td><img src="docs/screenshots/calendar-new-event.png" alt="New event editor"><br><sub>Create, edit and delete events, recurring ones included.</sub></td>
</tr>
</table>

<details>
<summary><b>Settings screens</b></summary>
<br>
<table>
<tr>
<td width="50%"><img src="docs/screenshots/settings-accounts.png" alt="Settings: accounts"><br><sub>Accounts</sub></td>
<td width="50%"><img src="docs/screenshots/settings-calendars.png" alt="Settings: calendars"><br><sub>Calendars</sub></td>
</tr>
<tr>
<td><img src="docs/screenshots/settings-ai.png" alt="Settings: AI"><br><sub>AI: keys, models, spam threshold</sub></td>
<td><img src="docs/screenshots/settings-mcp.png" alt="Settings: MCP"><br><sub>MCP: connected apps, tokens, permissions</sub></td>
</tr>
<tr>
<td><img src="docs/screenshots/settings-mcp-log.png" alt="Settings: MCP log"><br><sub>MCP call log</sub></td>
<td><img src="docs/screenshots/settings-appearance.png" alt="Settings: Appearance"><br><sub>Appearance: theme, mode, accent, density, font and custom colours</sub></td>
</tr>
</table>
</details>

<sub>Screenshots use fictional demo data (`tools/demo/run.sh`).</sub>

## Features
- **Unified inbox** across IMAP accounts (presets for Gmail, iCloud, Fastmail, Yahoo and AOL; Proton via the Bridge; or any IMAP server), with live updates via IDLE.
- **Folders and search**: search the local cache or the mail servers. Plus read/unread, archive, drag-and-drop to folders,
  and multi-select (Shift/Cmd-click) with batch archive and move.
- **Attachments**: image thumbnails, PDF and image previews, one-click downloads; images embedded in HTML mail just show.
- **Compose, reply, reply-all, forward** over SMTP, with a 5-second undo. Drafts are local-first and mirrored to each account's Drafts folder.
- **AI triage** (optional, bring your own keys): [TypeSafe Jev](https://typesafe.ai) decides spam, category and needs-reply;
  Claude writes one-line summaries and a daily brief.
- **Home screen**: AI brief, the next few days of events, unopened mail grouped by category, and an optional daily photo.
- **Calendars** over CalDAV (Nextcloud, iCloud, Fastmail, Radicale, …), with create/edit/delete and recurring events. Invite people by email, and resend when something changes.
- **Block senders** across every account (an address or a whole domain), with their mail sent to Junk, Trash or Archive.
- **Privacy**: remote images blocked by default (per-site allowlist), HTML mail in a sandboxed iframe, RFC 8058 one-click unsubscribe.
- **MCP server**: list, search and read mail, list events, create drafts, and optionally add events, mark read or archive. Every call is logged.
- **Two themes**: Hakushi (paper and ink, the default) and Classic, each in light and dark. Make them yours: accent colour, custom colours (import/export JSON), compact density and font.
- Credentials and API keys encrypted at rest (AES-GCM) with a key that stays in your `.env`.

Single user by design: one owner token, no accounts system, no telemetry.

## Quick start
```
git clone https://github.com/smcelhinney/hakushi.git && cd hakushi
scripts/gen-secrets.sh > .env     # back up SECRET_KEY!
scripts/deploy.sh                 # Podman; see the install guide for Docker
```
Open `http://<server-ip>:8787`, sign in with `OWNER_TOKEN` from `.env`, and add an account under Settings.

## Documentation
- [Install](docs/INSTALL.md): running it, updates, auto-start, public access and backups
- [Configuration](docs/CONFIGURATION.md): accounts, calendars, AI, Home screen and privacy
- [MCP setup](docs/MCP.md): connecting Claude.ai, ChatGPT and Claude Code; tools and security
- [API reference](docs/API.md): the REST API the UI uses
- [Desktop app](docs/DESKTOP.md): the Electron app for macOS, Windows and Linux
- [Contributing](CONTRIBUTING.md): dev setup, tests, demo data
- [Design notes](PLAN.md): the original plan
- Brand: logos in [`brand/`](brand), outlined from Zen Maru Gothic and Outfit (SIL OFL)

## License
[MIT](LICENSE)
