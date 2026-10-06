#!/bin/bash
# Double-click to install or update InVenTO on this Mac.
cd "$(dirname "$0")" || exit 1
/bin/bash ./scripts/install.sh "$@"
RC=$?
echo
[ $RC -eq 0 ] || echo "The installer stopped. A log is in ${TMPDIR:-/tmp/}invento-install.log"
read -r -p "Press Return to close this window. " _
exit $RC
