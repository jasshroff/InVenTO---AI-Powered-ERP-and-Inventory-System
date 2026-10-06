#!/bin/bash
# Run after this Mac's IP address changed, so phones can keep using https://<ip>:5443
cd "$(dirname "$0")" || exit 1
/bin/sh ./scripts/setup-https.sh "$@"
echo
read -r -p "Press Return to close this window. " _
