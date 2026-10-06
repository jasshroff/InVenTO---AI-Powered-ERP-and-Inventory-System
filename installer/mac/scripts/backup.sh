#!/bin/sh
# Backs up the InVenTO database to backups/invento-<date>-<time>.archive.gz, keeps the newest
# INVENTO_BACKUP_KEEP (default 30) and, if INVENTO_BACKUP_COPY_DIR is set in .env, copies the backup
# there too (a USB drive, NAS or iCloud Drive folder - so a dead disk doesn't take the data with it).
#
# Run daily by launchd (com.invento.backup, --scheduled) or by "Backup now.command".
. "$(dirname "$0")/common.sh"
mkdir -p "$ROOT/logs"
LOGF="$ROOT/logs/backup.log"
log() { _l="$(date '+%Y-%m-%d %H:%M:%S')  $*"; echo "$_l" >> "$LOGF"; echo "$_l"; }

WAIT=60; [ "${1:-}" = "--scheduled" ] && WAIT=600   # after a restart Docker may still be starting
wait_docker "$WAIT" || { log "FAILED  Docker Desktop is not running"; exit 1; }
if ! database_running; then
  [ "${1:-}" = "--scheduled" ] && sleep 60
  database_running || { log "FAILED  the InVenTO database is not running (start InVenTO, then back up)"; exit 1; }
fi

FILE=$(backup_now) || { log "FAILED  mongodump or copying the backup out of the container failed"; exit 1; }
log "OK  $(basename "$FILE") ($(du -h "$FILE" | cut -f1 | tr -d ' '))"

KEEP=$(env_get "$ROOT/.env" INVENTO_BACKUP_KEEP); KEEP=${KEEP:-30}
prune_backups "$(backup_dir)" "$KEEP"

COPY_DIR=$(env_get "$ROOT/.env" INVENTO_BACKUP_COPY_DIR)
if [ -n "$COPY_DIR" ]; then
  if mkdir -p "$COPY_DIR" 2>/dev/null && cp "$FILE" "$(backup_dir)/invento.env" "$COPY_DIR/" 2>/dev/null; then
    prune_backups "$COPY_DIR" "$KEEP"; log "OK  copied to $COPY_DIR"
  else
    log "WARN  could not copy to $COPY_DIR (drive not connected?)"
  fi
fi
exit 0
