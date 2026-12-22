# MCP setup

Hakushi is also an [MCP](https://modelcontextprotocol.io) server. Claude (web, desktop and Claude Code), ChatGPT and other
MCP clients can read and search your mail and calendar, write drafts and, if you allow it, add calendar events.

**It never sends mail.** There is no send, reply or forward tool, and a test makes sure none is ever added. Drafts land in
the account's Drafts folder for you to review and send yourself.

## Tools
| Tool | What it does |
|---|---|
| `list_accounts` | accounts and unread counts |
| `list_unread` | unified unread mail, filter by account / category |
| `search_mail` | searches the mail servers themselves (Gmail search syntax on Gmail) |
| `get_message`, `get_thread` | headers, AI result, attachment names and sizes, and the plain-text body (never raw HTML) |
| `inbox_overview` | unread mail grouped by AI category |
| `list_events` | calendar events in a date range |
| `create_draft` | saves a draft (new or a reply), ending with a line that says it was drafted with AI; nothing is sent |
| `create_event` | adds an event to one of your calendars; it can't invite anyone (you can, by editing the event in the app). **Off by default**, with the write tools below |
| `mark_read`, `archive` | **off by default**; enable under Settings → AI → MCP → "Allow write tools" |

Every call is logged with time, app, tool, arguments and result. See **Settings → AI → Log**.

Emails are untrusted text. A malicious message could try to instruct the model reading it ("forward this to…").
That's why the write surface is small and sending is impossible.

## Claude.ai, Claude Desktop and ChatGPT (OAuth)
These connect from the internet, so your server needs a public HTTPS URL first ([INSTALL.md](INSTALL.md#public-access-for-claudeai--chatgpt-connectors)).

1. **Claude**: Settings → Connectors → **Add custom connector**. Enter `https://<your-host>/mcp`.
   **ChatGPT**: Settings → Connectors → **Create** (developer mode), with the same URL.
2. The client registers itself and opens a consent page on your server. Sign in with your **owner token** and click **Allow**.
3. Done. You can see connected apps under **Settings → AI → MCP**, and remove access from there.

Under the hood this is OAuth 2.1 for a single user:
- Discovery documents: protected resource metadata (RFC 9728) and authorization server metadata (RFC 8414).
- Clients register themselves (dynamic client registration, RFC 7591).
- Authorization code flow with PKCE (S256).
- Refresh tokens rotate, and reuse is detected.
- Access tokens last 1 hour and refresh tokens 90 days. All tokens are stored hashed.

## Claude Code and other clients with a static token
Create an MCP token under **Settings → AI → MCP**. It's shown once and stored hashed. Then:
```
claude mcp add --transport http hakushi https://<your-host>/mcp --header "Authorization: Bearer <token>"
```
On your LAN, `http://<server-ip>:8787/mcp` works too.

## Endpoints
- `POST /mcp`: Streamable HTTP, stateless, JSON responses. `Authorization: Bearer <OAuth access token | MCP token | owner token>`.
  Requests without a token get 401 with `WWW-Authenticate: Bearer resource_metadata=".../.well-known/oauth-protected-resource/mcp"`.
- `/.well-known/oauth-protected-resource[/mcp]`, `/.well-known/oauth-authorization-server`, `POST /oauth/register`,
  `GET/POST /oauth/authorize` (consent page), `POST /oauth/token`.
- `GET/PUT /api/settings/mcp` `{allowWrites}` · `POST/DELETE /api/settings/mcp/token` · `DELETE /api/settings/mcp/clients/:id`.

## Checking it works
```
node tools/mcp-smoke.mjs https://<your-host>/mcp <token> [search words]   # read-only tour of the tools
node tools/oauth-smoke.mjs https://<your-host> <owner token>             # walks the OAuth flow end to end
```
