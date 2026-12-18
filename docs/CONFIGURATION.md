# Configuration

Everything is configured in the app under **Settings**. Nothing is hard-coded, and keys are encrypted at rest.

## Accounts
Pick a provider in **Settings → Accounts → Add account** and give your address and password. The server tests the login
before saving anything.

| Provider | IMAP | SMTP | Password |
|---|---|---|---|
| Gmail | imap.gmail.com:993 | smtp.gmail.com:465 | [App password](https://myaccount.google.com/apppasswords) (needs 2-Step Verification) |
| iCloud | imap.mail.me.com:993 | smtp.mail.me.com:587 (STARTTLS) | App-specific password from [account.apple.com](https://account.apple.com) → Sign-In and Security |
| Fastmail | imap.fastmail.com:993 | smtp.fastmail.com:465 | [App password](https://www.fastmail.help/hc/en-us/articles/360058752854) with IMAP and SMTP access |
| Yahoo | imap.mail.yahoo.com:993 | smtp.mail.yahoo.com:465 | App password from [Account security](https://login.yahoo.com/account/security) |
| AOL | imap.aol.com:993 | smtp.aol.com:465 | App password from [Account security](https://login.aol.com/account/security) |
| Spacemail | mail.spacemail.com:993 | mail.spacemail.com:465 | Your mailbox password |
| Other IMAP | your server | set under the account's Sending settings | Whatever your server wants |

- **iCloud with a custom domain**: put your custom address in Email and your @icloud.com address in Username.
  App-specific passwords only sign in with the iCloud address.
- **Sent mail**: Gmail, Yahoo and AOL file a copy in Sent themselves; for everyone else Hakushi saves the copy over IMAP.
- **Outlook.com and Microsoft 365** need OAuth2 and aren't supported yet ([#2](https://github.com/smcelhinney/hakushi/issues/2)).

### Proton Mail (via Proton Mail Bridge)
Proton has no IMAP of its own. [Proton Mail Bridge](https://proton.me/mail/bridge) (paid plans) runs on a machine you
control and offers IMAP and SMTP. Run it next to the server and add the account as **Other IMAP**:
1. Install the Bridge on the server, log in (`protonmail-bridge --cli`, then `login`), and run `info` to see its ports
   (usually IMAP 1143 and SMTP 1025, both STARTTLS) and the **Bridge password**. That is not your Proton password.
2. The Bridge listens on 127.0.0.1 only, so the container must reach it there: give the service `network_mode: host`
   in `compose.override.yaml`, or run the Bridge in a container on the same network.
3. The Bridge's TLS certificate is self-signed. Export it (`cert export` in the CLI, or Settings → Export TLS certificates
   in the app), copy `cert.pem` to `data/proton-bridge.pem`, add `NODE_EXTRA_CA_CERTS=/data/proton-bridge.pem` to `.env`,
   and restart.
4. In Hakushi: **Other IMAP**, host `127.0.0.1`, port 1143, SSL off, the Bridge password. Then under the account's
   **Sending** settings: host `127.0.0.1`, port 1025, SSL off.

The Bridge must keep running for mail to sync. This setup hasn't been tested end to end yet; reports welcome.

- **Name and colour**: shown in the sidebar and on message rows.
- **Sending**: SMTP host, port, security (SSL on 465, STARTTLS otherwise) and the name recipients see.
  **Test login** checks the credentials without sending anything.
- **Avatars**: the server looks up a [Gravatar](https://gravatar.com) for each account's address, caches it, and serves it
  itself, so your browser never contacts Gravatar. Without one, the avatar shows the account's initial.

## Calendars
- **Nextcloud**: the server URL is enough (`/remote.php/dav` is added for you).
- **Any other CalDAV server**: pick **Other CalDAV** and give its DAV URL. Radicale, Baïkal and others work, and so do:
  - **iCloud**: `https://caldav.icloud.com/`, your Apple ID email as the username and an app-specific password
    (the same kind as for mail).
  - **Fastmail**: `https://caldav.fastmail.com/dav/`, your Fastmail address and an app password with CalDAV access.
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

## Appearance
Settings → Appearance, saved in each browser:
- **Theme**: Hakushi (paper and ink, the default) or Classic (the original dark look). **Mode**: follow the system, or force light or dark.
- **Accent**: a preset or any colour. It's adjusted per mode (darker on light grounds, lighter on dark) until text in it
  passes WCAG AA (4.5:1). Hover and tint shades, and the text colour on accent fills, are derived from it.
- **Density**: comfortable or compact (tighter rows in the message list, sidebar and Home screen).
- **Font**: the theme's own (Outfit for Hakushi, the system font for Classic), Outfit, System, or Atkinson Hyperlegible. All bundled with the app.
- **Custom colours**: override any surface, text, button or status colour, separately for light and dark. Pairs that
  become hard to read are flagged with their contrast ratio. **Export**/**Import** a theme as JSON (the design system's
  `tokens.json` shape, so a tokens file can be pasted in directly); **Reset to Hakushi** clears everything.

## Home screen
- **Daily photo**: Lorem Picsum by default, which needs no key. Add an Unsplash access key to theme it with a search word.
  **New photo** (next to the credit) swaps today's photo for another one matching your theme, or a random one without a key.
- **Brief**: needs AI switched on and a Claude key.

## MCP
See [MCP.md](MCP.md).

## Blocked senders
Block from a message (**Block sender** in the reader toolbar), from a multi-selection (**Block senders…**), or in
**Settings → Blocked senders**. One list covers every account:
- Block one address, or everyone at a domain (subdomains included; `+tags` are ignored). Your own addresses and
  domains can't be blocked; shared providers such as gmail.com get a warning.
- Their mail goes to Junk (default), Trash or Archive, marked read, and is never sent to the AI. This covers their mail in
  your inboxes and, when the destination is Trash or Archive, in each account's Spam/Junk folder too. Optionally move what's
  already there as well.
- Hakushi enforces the list while it runs (IMAP has no portable server-side filters), so another mail app may show a
  blocked message for a few seconds before it's moved.

## Not spam and trusted senders
When the AI marks something **Likely spam** by mistake, click **Not spam** next to the label. That clears the mark on all mail
from that sender and trusts them, so the AI never marks their mail as spam again (and lifts a block on that address). If the
message was in an account's Spam folder it's moved back to the inbox. Manage the list in **Settings → Senders**.

## Images and privacy
- **Remote images** are blocked by default. **Load images** shows them and remembers the sender's site (e.g. `example-shop.com`),
  so that site's mail loads images automatically from then on. **Stop** undoes that.
  The list is also available in the API (`/api/images/allowed`).
- **HTML mail** is sanitised (DOMPurify) and shown in a sandboxed iframe.
- **Unsubscribe**: for mail with a List-Unsubscribe header, the button uses RFC 8058 one-click when the sender supports it.
  Otherwise it opens their unsubscribe page or a pre-filled email.
