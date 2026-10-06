#!/bin/bash
# Back up the InVenTO database now (it is also backed up automatically every day).
cd "$(dirname "$0")" || exit 1
/bin/sh ./scripts/backup.sh
echo
read -r -p "Press Return to close this window. " _
