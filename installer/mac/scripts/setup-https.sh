#!/bin/sh
# HTTPS for phones / tablets on the shop network (browsers only allow camera scanning over HTTPS).
# Detects this Mac's network addresses, saves them as TLS_HOSTS in .env and restarts the web
# container, which issues a certificate for them. Run it again whenever this Mac's IP address changes.
#
#   ./scripts/setup-https.sh                 # auto-detect
#   ./scripts/setup-https.sh 192.168.1.50    # or give addresses / names yourself
. "$(dirname "$0")/common.sh"

if [ $# -gt 0 ]; then HOSTS=$(echo "$*" | tr ' ' ','); else HOSTS=$(lan_addresses); fi
[ -n "$HOSTS" ] || die "Couldn't detect this Mac's network address. Run: $0 <ip-address>"

env_set "$ROOT/.env" TLS_HOSTS "$HOSTS"
compose up -d frontend || die "Restarting the web container failed."

FIRST=$(echo "$HOSTS" | tr ',' '\n' | grep -E '^[0-9.]+$' | head -1); FIRST=${FIRST:-$(echo "$HOSTS" | cut -d, -f1)}
echo ""
echo "HTTPS is on for: $HOSTS"
echo "On each phone / tablet (same Wi-Fi):"
echo "  1. Open  http://$FIRST:$(env_port http)/secure.html  and follow the steps (install InVenTO's certificate once)"
echo "  2. Then use  https://$FIRST:$(env_port https)"
