#!/usr/bin/env bash
# Rebuild the image and replace the running container (podman-compose's `up --build` doesn't always recreate).
set -euo pipefail
cd "$(dirname "$0")/.."
podman compose build
podman compose down
podman compose up -d
for _ in $(seq 1 60); do curl -sf -o /dev/null "http://127.0.0.1:${PORT:-8787}/health" && { echo "up"; exit 0; }; sleep 0.5; done
echo "server didn't come up; see: podman logs unified-inbox" >&2; exit 1
