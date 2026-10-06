#!/bin/bash
# Restores the InVenTO database from a backup. EVERYTHING entered since that backup is replaced.
# A fresh backup of the current data is taken first, so a restore can itself be undone.
#
#   ./scripts/restore.sh                                   # pick from a list
#   ./scripts/restore.sh /Volumes/USB/invento-20261006-2100.archive.gz
. "$(dirname "$0")/common.sh"

docker_running || die "Docker Desktop is not running. Start it and try again."
database_running || { compose up -d mongodb >/dev/null 2>&1; sleep 10; }
DIR=$(backup_dir)
FILE=${1:-}

if [ -z "$FILE" ]; then
  LIST=$(ls -1t "$DIR"/invento-*.archive.gz 2>/dev/null | head -15)
  [ -n "$LIST" ] || die "No backups in $DIR. Pass one as an argument."
  echo; i=0
  for f in $LIST; do i=$((i + 1)); printf "  %2d. %s   %s   %s\n" "$i" "$(basename "$f")" "$(date -r "$f" '+%d %b %Y %H:%M')" "$(du -h "$f" | cut -f1 | tr -d ' ')"; done
  printf "\n  Restore which backup? (number) "; read -r N
  case "$N" in ''|*[!0-9]*) die "No backup chosen.";; esac
  FILE=$(echo "$LIST" | sed -n "${N}p")
  [ -n "$FILE" ] || die "No backup chosen."
fi
[ -f "$FILE" ] || die "Not found: $FILE"

printf "\n  ${C_YELLOW}Restoring %s${C_OFF}\n" "$(basename "$FILE")"
printf "  ${C_YELLOW}Every bill, stock change and setting made after this backup will be replaced on ALL counters.${C_OFF}\n"
printf "  Type RESTORE to continue: "; read -r CONFIRM
[ "$CONFIRM" = "RESTORE" ] || die "Cancelled. Nothing was changed."

step "Backing up the current data first"
SAFETY=$(backup_now -before-restore) || die "Could not back up the current data, so nothing was changed."
ok "Saved $SAFETY"

step "Restoring"
compose stop frontend backend ai-service >/dev/null 2>&1
if ! restore_archive "$FILE"; then
  warn "Restore failed. Putting back the data from before the restore..."
  restore_archive "$SAFETY" && warn "The data from before the restore is back." || warn "Could not put it back automatically: restore $SAFETY by hand."
  compose up -d >/dev/null 2>&1
  die "Restore failed."
fi
compose up -d >/dev/null 2>&1
ok "Restored. Counters may need to sign in again."
