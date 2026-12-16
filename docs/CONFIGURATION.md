# Configuration

Everything is configured in the app under **Settings**. Nothing is hard-coded, and keys are encrypted at rest.

## Accounts
- **Name and colour**: shown in the sidebar and on message rows.
- **Sending**: SMTP host, port, security (SSL on 465, STARTTLS otherwise) and the name recipients see.
  **Test login** checks the credentials without sending anything.
- **Avatars**: the server looks up a [Gravatar](https://gravatar.com) for each account's address, caches it, and serves it
  itself, so your browser never contacts Gravatar. Without one, the avatar shows the account's initial.

## Calendars
- **Nextcloud**: the server URL is enough (`/remote.php/dav` is added for you).
- **Any other CalDAV server**: Radicale, Baïkal, Fastmail and others work with their DAV URL.
- **Read-only calendars**: generated ones such as Nextcloud's birthdays can be shown but not edited.
- **Per calendar**: toggle each one on or off and pick its colour.

## AI (optional)
AI features are off until you add keys and switch them on. Two providers do different jobs:

| What | Provider | When |
|---|---|---|
| Spam?, category (people / newsletter / marketing / notification / receipt / booking), needs a reply? | [TypeSafe Jev](https://typesafe.ai), a cheap decision model | every new inbox message |
| One-line summary and any date mentioned | Claude | people, needs-reply and booking mail only |
| The Home screen brief | Claude | when unread mail or events change, at most a few times a day |

The settings:
- **Keys**: a Jev key and a Claude key. They're write-only: once saved, the app never shows them again.
- **Models**: one Claude model for summaries and one for the brief.
- **Spam threshold**: how confident Jev must be before a message is marked "Likely spam". Spam is badged and grouped, never moved.
- **Excluded accounts**: mail from these accounts is never sent to any AI provider.
- **Test keys**: checks both keys.

Only inbox mail in the sync window is triaged: the last 30 days, plus anything unread. Each message is triaged once.
To re-run triage on one message, use **Re-run** in its AI panel.

## Home screen
- **Daily photo**: Lorem Picsum by default, which needs no key. Add an Unsplash access key to theme it with a search word.
- **Brief**: needs AI switched on and a Claude key.

## MCP
See [MCP.md](MCP.md).

## Images and privacy
- **Remote images** are blocked by default. **Load images** shows them and remembers the sender's site (e.g. `example-shop.com`),
  so that site's mail loads images automatically from then on. **Stop** undoes that.
  The list is also available in the API (`/api/images/allowed`).
- **HTML mail** is sanitised (DOMPurify) and shown in a sandboxed iframe.
- **Unsubscribe**: for mail with a List-Unsubscribe header, the button uses RFC 8058 one-click when the sender supports it.
  Otherwise it opens their unsubscribe page or a pre-filled email.
