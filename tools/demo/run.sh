#!/usr/bin/env bash
# Regenerate the README screenshots from fictional demo data. Nothing touches real accounts:
# a throwaway Dovecot (IMAP), Radicale (CalDAV) and app server run on their own podman network.
#   tools/demo/run.sh            # writes docs/screenshots/*.png, then removes the containers
#   KEEP=1 tools/demo/run.sh     # leave the demo running on http://127.0.0.1:18790 to look around
set -euo pipefail
cd "$(dirname "$0")/../.."
NET=ui-demo; PORT=18790; B="http://127.0.0.1:$PORT"
DATA="$PWD/tools/demo/.data"; CFG="$PWD/tools/demo/.radicale"
TOKEN=$(openssl rand -hex 24)
cleanup() { podman rm -f ui-demo-server ui-demo-dovecot ui-demo-radicale >/dev/null 2>&1 || true; rm -rf "$DATA" "$CFG"; }
cleanup
podman network exists $NET || podman network create $NET >/dev/null
mkdir -p "$DATA" "$CFG" docs/screenshots
printf '[server]\nhosts = 0.0.0.0:5232\n[auth]\ntype = htpasswd\nhtpasswd_filename = /config/users\nhtpasswd_encryption = plain\n[storage]\nfilesystem_folder = /tmp/collections\n[rights]\ntype = owner_only\n' > "$CFG/config"
echo "alex:pass" > "$CFG/users"

echo "· mail + calendar servers"
podman run -d --name ui-demo-dovecot --network $NET -e USER_PASSWORD=pass docker.io/dovecot/dovecot:latest >/dev/null
podman run -d --name ui-demo-radicale --network $NET -v "$CFG":/config:ro,Z docker.io/tomsquest/docker-radicale:latest >/dev/null
sleep 4
NET=$NET scripts/node.sh node /app/tools/demo/seed-mail.mjs 2>&1 | grep -v "npm notice"
NET=$NET scripts/node.sh node /app/tools/demo/seed-cal.mjs 2>&1 | grep -v "npm notice"

echo "· app server (image localhost/hakushi; build it with: podman compose build)"
podman run -d --name ui-demo-server --network $NET --userns=keep-id -e NODE_TLS_REJECT_UNAUTHORIZED=0 \
  -e OWNER_TOKEN="$TOKEN" -e SECRET_KEY="$(openssl rand -base64 32)" -v "$DATA":/data:Z -p 127.0.0.1:$PORT:8787 localhost/hakushi:latest >/dev/null
for _ in $(seq 1 60); do curl -sf -o /dev/null $B/health && break; sleep 0.5; done
api() { curl -sf -o /dev/null -w "%{http_code}" -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' "$@"; echo; }
acct() { api -d "{\"imapHost\":\"ui-demo-dovecot\",\"imapPort\":31143,\"imapSecure\":false,\"email\":\"$2\",\"username\":\"$1\",\"password\":\"pass\",\"name\":\"$3 ($2)\",\"colour\":\"$4\"}" $B/api/accounts; }
echo -n "  personal account: "; acct alex alex@fernbrook.me Personal "#8b5cf6"
echo -n "  work account: "; acct work alex@larchworks.io Work "#10b981"
echo -n "  calendars: "; api -d '{"preset":"other","serverUrl":"http://ui-demo-radicale:5232/","username":"alex","password":"pass","name":"Home server"}' $B/api/cal/accounts
for id in 1 2; do api -X PATCH -d '{"fromName":"Alex Morgan"}' $B/api/accounts/$id/smtp >/dev/null 2>&1 || true; done
echo "· waiting for sync"
for _ in $(seq 1 60); do
  n=$(curl -s -H "Authorization: Bearer $TOKEN" "$B/api/inbox?all=1&limit=100" | python3 -c "import json,sys;print(len(json.load(sys.stdin)['items']))" 2>/dev/null || echo 0)
  [ "$n" -ge 16 ] && break; sleep 1
done
sleep 3
echo "· AI results, brief and MCP activity (no AI service is called)"
DATA_MOUNT=1 scripts/node.sh node /app/tools/demo/seed-db.mjs /app/tools/demo/.data/inbox.db 2>&1 | grep -v "npm notice"
# Placeholder keys so the AI screens show as configured. Every inbox message already has a result, so nothing is sent for triage.
echo -n "  AI settings: "; api -X PUT -d '{"enabled":true,"jevKey":"demo-jev-key","claudeKey":"demo-claude-key"}' $B/api/settings/ai

# No daily photo in the demo: the screenshots show the theme itself.
echo -n "  background photo off: "; api -X PUT -d '{"enabled":false}' $B/api/settings/background
echo "· screenshots"
shoot() { podman run --rm --network host -e BASE=$B -e OWNER_TOKEN="$TOKEN" "$@" -v "$PWD/docs/screenshots":/out:Z -v "$PWD/tools/demo":/s:Z localhost/ui-shot node /s/shots.mjs; }
shoot -e MODE=light                                                     # Paper: every screen
shoot -e MODE=dark -e ONLY=today,inbox-ai-summary,calendar-week         # Ink: the headline screens
if [ -n "${KEEP:-}" ]; then echo "Demo running at $B (token: $TOKEN). Remove with: podman rm -f ui-demo-server ui-demo-dovecot ui-demo-radicale"; else cleanup; fi
