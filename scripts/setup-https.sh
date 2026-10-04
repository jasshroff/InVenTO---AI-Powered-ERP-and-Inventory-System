#!/bin/sh
# Turn on HTTPS for phones / tablets on the shop network (needed for camera scanning).
# Detects this computer's network address(es), saves them to .env as TLS_HOSTS and restarts the
# web container, which issues a certificate for them. Run it again if the computer's IP changes.
#
#   ./scripts/setup-https.sh                 # auto-detect
#   ./scripts/setup-https.sh 192.168.1.50    # or give addresses / names yourself
set -eu
cd "$(dirname "$0")/.."

if [ $# -gt 0 ]; then
  HOSTS=$(echo "$*" | tr ' ' ',')
else
  HOSTS=""
  if command -v ipconfig >/dev/null 2>&1 && ipconfig getifaddr en0 >/dev/null 2>&1; then   # macOS
    for i in en0 en1 en2; do ip=$(ipconfig getifaddr "$i" 2>/dev/null || true); [ -n "$ip" ] && HOSTS="$HOSTS,$ip"; done
    name=$(scutil --get LocalHostName 2>/dev/null || true); [ -n "$name" ] && HOSTS="$HOSTS,$name.local"
  elif command -v hostname >/dev/null 2>&1; then                                            # Linux
    for ip in $(hostname -I 2>/dev/null || true); do case "$ip" in *:*|172.*) ;; *) HOSTS="$HOSTS,$ip";; esac; done
    HOSTS="$HOSTS,$(hostname).local"
  fi
  HOSTS=$(echo "$HOSTS" | sed 's/^,//')
fi

if [ -z "$HOSTS" ]; then
  echo "Couldn't detect this computer's network address. Run: $0 <ip-address>" >&2
  exit 1
fi

touch .env
if grep -q '^TLS_HOSTS=' .env; then
  sed -i.bak "s|^TLS_HOSTS=.*|TLS_HOSTS=$HOSTS|" .env && rm -f .env.bak
else
  printf '\nTLS_HOSTS=%s\n' "$HOSTS" >> .env
fi

docker compose up -d frontend

FIRST=$(echo "$HOSTS" | cut -d, -f1)
echo ""
echo "HTTPS is on for: $HOSTS"
echo "On each phone / tablet (same Wi-Fi):"
echo "  1. Open  http://$FIRST:5173/secure.html  and follow the steps (install InVenTO's certificate once)"
echo "  2. Then use  https://$FIRST:5443"
