#!/usr/bin/env bash
# Print fresh values for .env. Keep SECRET_KEY backed up somewhere safe:
# without it the stored mail passwords can't be decrypted.
set -euo pipefail
echo "OWNER_TOKEN=$(openssl rand -base64 48 | tr -d '\n=+/' | cut -c1-48)"
echo "SECRET_KEY=$(openssl rand -base64 32)"
