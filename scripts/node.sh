#!/usr/bin/env bash
# Run any node/npm command inside a throwaway Node 22 container (nothing installed on the host).
#   scripts/node.sh npm install
#   scripts/node.sh npm test
#   PUBLISH=1 scripts/node.sh npm run dev -w server   # also exposes port 8787 on localhost
#   NET=ui-test scripts/node.sh npm run test:imap -w server  # join a podman network (integration tests)
set -euo pipefail
cd "$(dirname "$0")/.."
args=(--rm --userns=keep-id -v "$PWD":/app:Z -w /app -e HOME=/tmp)
[ -t 0 ] && args+=(-it)
[ -f .env ] && args+=(--env-file .env)
[ -n "${NET:-}" ] && args+=(--network "$NET")
[ -n "${PUBLISH:-}" ] && args+=(-p "127.0.0.1:${PORT:-8787}:8787" -e DATA_DIR=/app/data)
exec podman run "${args[@]}" docker.io/library/node:22-bookworm-slim "$@"
