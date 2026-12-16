#!/usr/bin/env bash
# Save a Cloudflare API token + account ID for deploying the website (the separate hakushi-site repo, cloned at site/).
# Written to .cloudflare.env: git-ignored and readable only by you. The token is never echoed.
set -euo pipefail
cd "$(dirname "$0")/.."
read -rsp "Cloudflare API token (hidden): " token; echo
read -rp "Cloudflare account ID: " account
[ -n "$token" ] && [ -n "$account" ] || { echo "Both are required." >&2; exit 1; }
umask 077
printf 'CLOUDFLARE_API_TOKEN=%s\nCLOUDFLARE_ACCOUNT_ID=%s\n' "$token" "$account" > .cloudflare.env
echo "Saved to $PWD/.cloudflare.env"
