# Install

Unified Inbox runs as one container on a machine you control (a home server, a NAS, a small VPS).
You need Podman (rootless works) or Docker with Compose, and `openssl`. You don't need Node on the host.

## 1. Get the code and create secrets
```
git clone https://github.com/smcelhinney/unified-inbox.git
cd unified-inbox
scripts/gen-secrets.sh > .env
```
`.env` now holds:
- `OWNER_TOKEN`: the password for the web UI and API. Keep it secret.
- `SECRET_KEY`: encrypts the stored mail passwords and API keys. **Back it up** (e.g. in a password manager).
  Without it, the stored passwords can't be decrypted.
- `PORT` (default 8787) and `DATA_DIR` (default `/data` in the container, mounted from `./data`).

## 2. Start it
```
scripts/deploy.sh          # builds the image and (re)starts the container
podman logs -f unified-inbox
```
`deploy.sh` uses `podman compose`; with Docker, run `docker compose build && docker compose up -d`.

Open **http://&lt;server-ip&gt;:8787** and sign in with `OWNER_TOKEN`.

## 3. Add accounts
In the app: **Settings → Accounts → Add account**. Or from the shell:
```
scripts/add-account.sh gmail you@gmail.com "Gmail"             # prompts for the password
scripts/add-account.sh spacemail you@example.com "Work"
```
- **Gmail** needs an [app password](https://myaccount.google.com/apppasswords) (2-Step Verification must be on).
- **Other providers**: choose "Other" and enter the IMAP host and port. For sending, set the SMTP server under
  the account's **Sending** settings.
- **Calendars**: **Settings → Calendars**. Nextcloud needs only the server URL; any other CalDAV server needs its DAV URL.

See [CONFIGURATION.md](CONFIGURATION.md) for AI, the Home screen and per-account options.

## Updating
```
git pull && scripts/deploy.sh
```
Database migrations run automatically on start.

## Auto-start on boot
The container uses `restart: always`. With rootless Podman, enable the user service and lingering once:
```
systemctl --user enable podman-restart.service
loginctl enable-linger "$USER"
```

## Public access (for Claude.ai / ChatGPT connectors)
The UI is fine on your LAN or a VPN. MCP connectors in Claude.ai and ChatGPT call your server from the internet, so
the server needs a public HTTPS URL. A [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/)
does this without opening ports:

- If `cloudflared` runs as a container on the same host, copy `compose.override.example.yaml` to `compose.override.yaml`
  (git-ignored) and set the name of its network. Then point the tunnel's public hostname at `http://unified-inbox:8787`.
- If you put **Cloudflare Access** in front, add bypass rules for `/mcp`, `/oauth/*` and `/.well-known/*`. MCP clients
  authenticate with OAuth themselves and can't get through an Access login page.

Everything under `/api` still needs the owner token or an OAuth token, but treat a public URL as public: use a long owner token.

## Backups
- **Daily snapshots**: the server snapshots its database to `data/backups/inbox-YYYY-MM-DD.db` and keeps 14.
- **To restore**:
  1. `podman compose down`
  2. Copy a backup over `data/inbox.db` and delete `data/inbox.db-wal` and `data/inbox.db-shm`.
  3. `podman compose up -d`
- **What a backup contains**: only encrypted secrets, so it's useless without `SECRET_KEY`. Store copies somewhere off the machine.
