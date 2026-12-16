#!/usr/bin/env bash
# Add a mail account to the running server. Prompts for the password (not echoed, not saved in history).
#   scripts/add-account.sh gmail you@gmail.com            -> name "Gmail (you@gmail.com)"
#   scripts/add-account.sh spacemail you@yourdomain.com "Work"   -> name "Work (you@yourdomain.com)"
set -euo pipefail
cd "$(dirname "$0")/.."
preset=${1:?usage: add-account.sh gmail|spacemail email [name]}
email=${2:?email required}
label=${3:-$( [ "$preset" = gmail ] && echo Gmail || echo Spacemail )}
# Always show the address so several accounts on the same provider are easy to tell apart.
case "$label" in *"$email"*) name=$label ;; *) name="$label ($email)" ;; esac
token=$(sed -n 's/^OWNER_TOKEN=//p' .env)
port=$(sed -n 's/^PORT=//p' .env); port=${port:-8787}
[ "$preset" = gmail ] && echo "Gmail needs an app password: myaccount.google.com/apppasswords"
read -rsp "Password for $email: " pass; echo
body=$(python3 -c 'import json,sys; print(json.dumps({"preset":sys.argv[1],"email":sys.argv[2],"name":sys.argv[3],"password":sys.stdin.read()}))' "$preset" "$email" "$name" < <(printf '%s' "$pass"))
unset pass
curl -sS -X POST "http://127.0.0.1:$port/api/accounts" \
  -H "Authorization: Bearer $token" -H 'content-type: application/json' --data-binary @- <<<"$body" \
  | python3 -c 'import json,sys; d=json.load(sys.stdin); print(json.dumps({k:d[k] for k in d if k!="folders"}, indent=2)); print("folders:", len(d.get("folders",[])))'
