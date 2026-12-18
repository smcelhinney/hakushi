#!/usr/bin/env bash
# Run the desktop end-to-end test in a container with a virtual display, against a throwaway Hakushi server.
# Needs the server image (from the repo root: podman compose build).
set -euo pipefail
cd "$(dirname "$0")/.."
PORT=18791; TOKEN=$(openssl rand -hex 24)
podman build -q -t localhost/hakushi-desktop-test -f test/Containerfile test >/dev/null
podman rm -f hakushi-desktop-e2e >/dev/null 2>&1 || true
podman run -d --name hakushi-desktop-e2e -e OWNER_TOKEN="$TOKEN" -e SECRET_KEY="$(openssl rand -base64 32)" \
  -p 127.0.0.1:$PORT:8787 localhost/hakushi:latest >/dev/null
trap 'podman rm -f hakushi-desktop-e2e >/dev/null 2>&1 || true' EXIT
for _ in $(seq 1 60); do curl -sf -o /dev/null "http://127.0.0.1:$PORT/health" && break; sleep 0.5; done
npm run build >/dev/null
podman run --rm --init --network host -v "$PWD":/app:Z -e SERVER="http://127.0.0.1:$PORT" -e OWNER_TOKEN="$TOKEN" \
  localhost/hakushi-desktop-test xvfb-run -a timeout 180 node test/e2e.mjs
