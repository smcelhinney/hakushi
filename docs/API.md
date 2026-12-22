# API reference

The web UI uses this API; you can script against it too. MCP endpoints are in [MCP.md](MCP.md).

## Auth
All `/api/*` need `Authorization: Bearer $OWNER_TOKEN` or the UI session cookie (`POST /api/login {token}`;
cookie writes also need `X-UI: 1`). `GET /api/events` is a Server-Sent Events stream (`changed` events).

## Accounts
- `GET /api/accounts`, `GET /api/accounts/:id`
- `POST /api/accounts/test`: `{preset:"gmail"|"spacemail" | imapHost/imapPort/imapSecure, email, password, username?}`
- `POST /api/accounts`: same + `name?`, `colour?`; tests login first, starts syncing
- `PATCH /api/accounts/:id` `{name?, colour?}` · `DELETE /api/accounts/:id`
- `POST /api/accounts/:id/sync`: sync now

## Mail
- `GET /api/inbox?all=0|1&account=&limit=&before=`: unified INBOX, unread only by default, cursor paging (`next`)
- `GET /api/folders`: accounts → visible folders with unread/total + sync state
- `GET /api/folders/:id/messages?refresh=1&limit=&before=`: syncs that folder on first open
- `GET /api/messages/:id`: full message; body downloaded + cached on first open (`bodyHtml` is raw, must be sanitised by the UI; embedded `cid:` images are already inlined as data: URIs). Includes `attachments: [{part, filename, mime, size}]`
- `GET /api/messages/:id/attachments/:part[?inline=1]`: download one attachment (decoded, up to 50 MB). `inline=1` previews images and PDFs in the browser; every other type is always served as a download (`application/octet-stream`, `nosniff`, sandbox CSP)
- `POST /api/messages/:id/seen` `{seen}` · `POST /api/messages/:id/archive` · `POST /api/messages/:id/move` `{folderId}` (same account only, not Drafts; drag a row onto a sidebar folder) · `POST /api/messages/archive` `{ids[]}` (each account's archive; returns archived + failed per account) · `POST /api/messages/move` `{ids[], folderId}` (all from the folder's account)
- `GET /api/search?q=&scope=local|server&account=&limit=`: local = cached mail, every word must match sender/subject/preview/summary; server = searches the mail servers (Gmail All Mail with Gmail syntax; others Inbox/Archive/Sent)
- `GET /api/sync/status`
- `GET /api/messages/:id/draft?mode=reply|replyAll|forward` · `POST /api/send` `{accountId, to[], cc[], bcc[], subject, text, replyTo?{messageId, mode}}` (copy to Sent, flags original) · `GET /api/contacts?q=` · `POST /api/accounts/:id/smtp-test`
- Drafts (local-first: saved to SQLite instantly, mirrored to each account's Drafts folder in the background; drafts made in other apps are imported): `GET /api/drafts?refresh=0|1` (items carry `draftStatus` pending/synced/error) · `GET /api/drafts/:id` (to/cc/bcc/subject/text/threading) · `POST /api/drafts` `{accountId, to, cc, bcc, subject, text, replyTo?, inReplyTo?, references?, draftId? (replace)}` · `DELETE /api/drafts/:id`; `POST /api/send` accepts `draftId` (removed after sending)
- `POST /api/messages/:id/unsubscribe` (one-click, public https only) · `POST /api/messages/:id/unsubscribe/requested` · `GET/POST/DELETE /api/images/allowed`

## Blocked senders
One list for every account. Hakushi enforces it: matching mail in the inbox (and in the spam folder when the destination is
Trash or Archive) is hidden at once (and kept away from AI), then moved on the server to the account's Junk, Trash or Archive
folder (created if missing).
- `GET /api/blocklist` → `{entries: [{id, pattern, kind: address|domain, action: junk|trash|archive, hits, lastHitAt, createdAt}]}`
- `GET /api/blocklist/preview?sender=&kind=address|domain` → `{pattern, kind, sharedProvider, existing, existingJunk, perAccount}` (matching mail on the servers in inboxes and in spam folders; 400 for your own address or domain)
- `POST /api/blocklist` `{sender, kind, action, moveExisting}` → `{entry, moved}` · `POST /api/blocklist/many` `{senders[], action, moveExisting}` (exact addresses)
- `DELETE /api/blocklist/:id` (mail already moved stays where it is)

## Trusted senders ("Not spam")
- `POST /api/messages/:id/not-spam` `{trust?: true}` → `{trusted, cleared, movedToInbox, unblocked, stillBlockedBy}`: clears the AI spam mark on the
  message and (when trusting) all cached mail from the sender, trusts the sender, lifts an address block on them, and moves the
  message to the inbox if it's in the account's spam folder
- `GET /api/trusted` · `POST /api/trusted` `{sender}` · `DELETE /api/trusted/:id`. AI triage never marks a trusted sender as spam.

## Calendar
- `GET/POST /api/cal/accounts` `{preset:"nextcloud"|"other", serverUrl, username, password, name?}` (tests login first; Nextcloud gets `/remote.php/dav` appended) · `DELETE /api/cal/accounts/:id` · `POST /api/cal/accounts/test`
- `GET /api/cal/calendars` · `PATCH /api/cal/calendars/:id` `{visible?, colour?}`
- `GET /api/cal/events?start=&end=`: expanded occurrences (recurrence, exceptions, timezones) for visible calendars
- `POST /api/cal/sync`
- `POST /api/cal/events` `{calendarId, title, start, end, allDay?, location?, description?, repeat?, attendees?, inviteFrom?}` · `PATCH /api/cal/events/:objectId` `{…fields, scope: all|this, recurrenceId?}` · `DELETE /api/cal/events/:objectId?scope=all|this&recurrenceId=` (If-Match; 412 if changed elsewhere)
  - `attendees` is everyone invited (`"Name <a@b>"` or `"a@b"`) and replaces the list; `inviteFrom` is the mail account that invites them, needed for the first invitee. Only the organizer can change the list, and only for a whole series. Saving emails nobody.
- `POST /api/cal/events/:objectId/invites` `{to?, tz?}` → `{sentAt, accepted, rejected}`: email the saved event to its invitees (or those in `to`) as a calendar invitation, from the organizer's account

## Today
- `GET /api/today?start=<local midnight ISO>&tz=<IANA>&days=4`: events, unread mail by group (needs_reply/people/bookings/updates/newsletters/spam/other), dates mentioned in mail, cached brief + `briefStale`
- `POST /api/today/brief` `{start, tz, force?}`: write (or reuse) the AI brief; regenerates only when unread mail/events change
- `GET /api/today/background?date=YYYY-MM-DD`: the day's photo (Unsplash API with a key, else Lorem Picsum), cached per date
- `POST /api/today/background/next` `{date}`: swap the day's photo for another (random, themed by the photo query when there's an Unsplash key); it becomes the day's cached photo
- `GET/PUT /api/settings/background` `{enabled?, query?, unsplashKey?}` (key write-only, encrypted)

## AI
- `GET /api/inbox?tab=all|people|reply|updates|newsletters|spam` (response includes `tabs` counts)
- `GET /api/settings/ai` · `PUT /api/settings/ai` `{enabled?, summaryModel?, spamThreshold?, excludedAccounts?, jevKey?, claudeKey?}` (keys write-only; `""` removes)
- `POST /api/settings/ai/test` · `POST /api/messages/:id/triage` (classify + summarise now, any folder)
