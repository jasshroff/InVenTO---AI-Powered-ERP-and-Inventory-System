#!/bin/bash
# Replace the InVenTO database with a backup. Asks which one and asks you to type RESTORE first.
cd "$(dirname "$0")" || exit 1
/bin/bash ./scripts/restore.sh "$@"
echo
read -r -p "Press Return to close this window. " _
