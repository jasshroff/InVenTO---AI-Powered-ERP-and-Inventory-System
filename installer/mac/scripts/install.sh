#!/bin/bash
# InVenTO installer for macOS. Run through "Install InVenTO.command" (double-click), or:
#   ./scripts/install.sh [--dir ~/InVenTO] [--cloud-url https://...] [--http-port 5173] [--https-port 5443]
#                        [--backup-time 21:00] [--keep-backups 30] [--backup-copy-dir /Volumes/USB/InVenTO]
#                        [--skip-backup] [--no-browser]
#
# Installs or updates InVenTO on the shop's main Mac: checks the Mac, installs Docker Desktop if
# missing (asks first), writes .env with this store's own secrets, loads or pulls the images, backs
# up the database before an update, starts InVenTO, sets up HTTPS for phones, schedules a daily
# backup and puts a shortcut on the desktop. Running it again is safe: secrets and data are kept.
set -u

. "$(dirname "$0")/common.sh"
PACKAGE_DIR=$ROOT
INSTALL_DIR="$HOME/InVenTO"
CLOUD_URL=""; HTTP_PORT=""; HTTPS_PORT=""; BACKUP_TIME=""; KEEP_BACKUPS=""; BACKUP_COPY_DIR=""
SKIP_BACKUP=0; NO_BROWSER=0
while [ $# -gt 0 ]; do
  case "$1" in
    --dir) INSTALL_DIR="$2"; shift 2;;
    --cloud-url) CLOUD_URL="$2"; shift 2;;
    --http-port) HTTP_PORT="$2"; shift 2;;
    --https-port) HTTPS_PORT="$2"; shift 2;;
    --backup-time) BACKUP_TIME="$2"; shift 2;;
    --keep-backups) KEEP_BACKUPS="$2"; shift 2;;
    --backup-copy-dir) BACKUP_COPY_DIR="$2"; shift 2;;
    --skip-backup) SKIP_BACKUP=1; shift;;
    --no-browser) NO_BROWSER=1; shift;;
    -h|--help) sed -n '2,12p' "$0"; exit 0;;
    *) die "Unknown option: $1 (see --help)";;
  esac
done

LOG="${TMPDIR:-/tmp}/invento-install.log"
exec > >(tee "$LOG") 2>&1

confirm() {  # confirm "question" [default y|n]
  _d=${2:-y}; _hint='[Y/n]'; [ "$_d" = n ] && _hint='[y/N]'
  printf "    %s %s " "$1" "$_hint"; read -r _a </dev/tty || _a=""
  [ -z "$_a" ] && _a=$_d
  case "$_a" in [Yy]*) return 0;; *) return 1;; esac
}

printf "\n  InVenTO installer for macOS\n  Install folder: %s\n" "$INSTALL_DIR"

# ---------------------------------------------------------------- 1. this Mac
step "Checking this Mac"
OS_MAJOR=$(sw_vers -productVersion | cut -d. -f1)
[ "$OS_MAJOR" -ge 12 ] || die "macOS $(sw_vers -productVersion) is too old for Docker Desktop. Update to macOS 13 or newer."
[ "$OS_MAJOR" -ge 13 ] || warn "macOS $(sw_vers -productVersion): current Docker Desktop needs macOS 13 or newer."
RAM_GB=$(( $(sysctl -n hw.memsize) / 1073741824 ))
[ "$RAM_GB" -ge 6 ] || die "This Mac has $RAM_GB GB of memory. InVenTO needs at least 8 GB."
[ "$RAM_GB" -ge 8 ] || warn "$RAM_GB GB of memory: InVenTO will run, but 8 GB or more is recommended."
ARCH=$(uname -m)   # arm64 (Apple silicon) or x86_64 (Intel)
mkdir -p "$INSTALL_DIR" || die "Cannot create $INSTALL_DIR"
FREE_GB=$(df -g "$INSTALL_DIR" | awk 'NR==2 { print $4 }')
[ "${FREE_GB:-99}" -ge 15 ] || warn "Only $FREE_GB GB free. Keep at least 15 GB free for InVenTO, its database and backups."
ok "macOS $(sw_vers -productVersion), $ARCH, $RAM_GB GB memory"

# ---------------------------------------------------------------- 2. Docker Desktop
step "Checking Docker Desktop"
if [ ! -d /Applications/Docker.app ] && ! command -v docker >/dev/null 2>&1; then
  note "Docker Desktop is not installed. InVenTO runs inside it."
  confirm "Download and install Docker Desktop now? (about 600 MB)" || die "Install Docker Desktop from https://www.docker.com/products/docker-desktop/ and run this installer again."
  case "$ARCH" in arm64) DARCH=arm64;; *) DARCH=amd64;; esac
  DMG="${TMPDIR:-/tmp}/Docker.dmg"
  curl -fL --progress-bar -o "$DMG" "https://desktop.docker.com/mac/main/$DARCH/Docker.dmg" || die "Download failed. Check the internet connection."
  MNT=$(mktemp -d)
  hdiutil attach -nobrowse -quiet -mountpoint "$MNT" "$DMG" || die "Could not open the Docker Desktop download."
  # Only install a Docker.app signed by Docker Inc (team 9BNSXJN65R)
  if ! codesign -dv "$MNT/Docker.app" 2>&1 | grep -q 'TeamIdentifier=9BNSXJN65R'; then
    hdiutil detach -quiet "$MNT"; die "The downloaded Docker Desktop is not signed by Docker Inc. Not installing it."
  fi
  note "Copying Docker to Applications (macOS may ask for your password)..."
  ditto "$MNT/Docker.app" /Applications/Docker.app 2>/dev/null || sudo ditto "$MNT/Docker.app" /Applications/Docker.app || { hdiutil detach -quiet "$MNT"; die "Could not copy Docker to Applications."; }
  hdiutil detach -quiet "$MNT"; rm -f "$DMG"
  ok "Docker Desktop installed"
fi

if ! docker_running; then
  note "Starting Docker Desktop (this can take a minute or two)..."
  open -g -a Docker 2>/dev/null || open -a /Applications/Docker.app
  note "If Docker Desktop shows its terms or asks for your password, accept / enter it. Signing in to Docker is optional - you can skip it."
  wait_docker 420 || die "Docker Desktop did not start. Open Docker from Applications and look at its message, then run this installer again."
fi
ok "Docker is running ($(docker version --format '{{.Server.Version}}' 2>/dev/null))"

# Docker Desktop must start by itself after a restart, or InVenTO stays down until someone opens it
AUTOSTART=0
for f in "$HOME/Library/Group Containers/group.com.docker/settings-store.json" "$HOME/Library/Group Containers/group.com.docker/settings.json"; do
  [ -f "$f" ] && grep -Eq '"(AutoStart|autoStart)"[[:space:]]*:[[:space:]]*true' "$f" && AUTOSTART=1
done
if [ "$AUTOSTART" = 0 ]; then
  mkdir -p "$HOME/Library/LaunchAgents"
  cat > "$HOME/Library/LaunchAgents/com.invento.docker-autostart.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.invento.docker-autostart</string>
  <key>ProgramArguments</key><array><string>/usr/bin/open</string><string>-g</string><string>-a</string><string>Docker</string></array>
  <key>RunAtLoad</key><true/>
</dict></plist>
EOF
  ok "Docker Desktop will start when you log in"
fi

# ---------------------------------------------------------------- 3. files and settings
step "Installing InVenTO files to $INSTALL_DIR"
mkdir -p "$INSTALL_DIR/scripts" "$INSTALL_DIR/backups" "$INSTALL_DIR/logs"
INSTALL_DIR=$(cd "$INSTALL_DIR" && pwd)
if [ "$PACKAGE_DIR" != "$INSTALL_DIR" ]; then
  cp "$PACKAGE_DIR/docker-compose.yml" "$PACKAGE_DIR/defaults.env" "$INSTALL_DIR/"
  cp "$PACKAGE_DIR"/scripts/*.sh "$INSTALL_DIR/scripts/"
  for f in "$PACKAGE_DIR"/*.command; do [ "$(basename "$f")" = "Install InVenTO.command" ] || cp "$f" "$INSTALL_DIR/"; done
  [ -f "$PACKAGE_DIR/README.md" ] && cp "$PACKAGE_DIR/README.md" "$INSTALL_DIR/"
fi
chmod +x "$INSTALL_DIR"/scripts/*.sh "$INSTALL_DIR"/*.command 2>/dev/null
xattr -dr com.apple.quarantine "$INSTALL_DIR" 2>/dev/null || true
ROOT=$INSTALL_DIR   # from here on, docker compose runs in the install folder
ENV_FILE="$ROOT/.env"

# A lost .env on a Mac that still has its data: take the copy every backup keeps
if [ ! -f "$ENV_FILE" ] && [ -f "$ROOT/backups/invento.env" ]; then
  cp "$ROOT/backups/invento.env" "$ENV_FILE"; ok "Restored settings from backups/invento.env"
fi
touch "$ENV_FILE"; chmod 600 "$ENV_FILE"

DEFAULTS="$PACKAGE_DIR/defaults.env"
VERSION=$(env_get "$DEFAULTS" INVENTO_VERSION)
[ -n "$VERSION" ] || die "defaults.env in this package has no INVENTO_VERSION. Rebuild the package with installer/package.sh."
IS_UPDATE=0; [ -n "$(env_get "$ENV_FILE" INVENTO_VERSION)" ] && IS_UPDATE=1

PREFIX=$(env_get "$DEFAULTS" INVENTO_IMAGE_PREFIX); [ -n "$PREFIX" ] || PREFIX=$(env_get "$ENV_FILE" INVENTO_IMAGE_PREFIX)
env_set "$ENV_FILE" INVENTO_IMAGE_PREFIX "${PREFIX:-ghcr.io/jasshroff/invento}"
env_set "$ENV_FILE" INVENTO_VERSION "$VERSION"
weak() { case "$1" in ''|change-me-in-production|replace-with-a-long-random-string) return 0;; *) return 1;; esac; }
if weak "$(env_get "$ENV_FILE" JWT_SECRET)"; then env_set "$ENV_FILE" JWT_SECRET "$(new_secret)"; ok "Created this store's sign-in secret (JWT_SECRET)"; fi
if weak "$(env_get "$ENV_FILE" CONNECTOR_SECRET_KEY)"; then env_set "$ENV_FILE" CONNECTOR_SECRET_KEY "$(new_secret)"; ok "Created this store's connector key (CONNECTOR_SECRET_KEY)"; fi
if [ -z "$(env_get "$ENV_FILE" TZ)" ]; then _tz=$(env_get "$DEFAULTS" TZ); env_set "$ENV_FILE" TZ "${_tz:-Asia/Kolkata}"; fi
[ -n "$(env_get "$ENV_FILE" INVYOX_LICENCE_REQUIRED)" ] || env_set "$ENV_FILE" INVYOX_LICENCE_REQUIRED true
if [ -n "$HTTP_PORT" ]; then env_set "$ENV_FILE" INVENTO_HTTP_PORT "$HTTP_PORT"; elif [ -z "$(env_get "$ENV_FILE" INVENTO_HTTP_PORT)" ]; then env_set "$ENV_FILE" INVENTO_HTTP_PORT 5173; fi
if [ -n "$HTTPS_PORT" ]; then env_set "$ENV_FILE" INVENTO_HTTPS_PORT "$HTTPS_PORT"; elif [ -z "$(env_get "$ENV_FILE" INVENTO_HTTPS_PORT)" ]; then env_set "$ENV_FILE" INVENTO_HTTPS_PORT 5443; fi
_key=$(env_get "$DEFAULTS" INVYOX_CLOUD_PUBLIC_KEY); [ -n "$_key" ] && env_set "$ENV_FILE" INVYOX_CLOUD_PUBLIC_KEY "$_key"
CLOUD=$CLOUD_URL
[ -n "$CLOUD" ] || CLOUD=$(env_get "$DEFAULTS" INVYOX_CLOUD_URL)
[ -n "$CLOUD" ] || CLOUD=$(env_get "$ENV_FILE" INVYOX_CLOUD_URL)
if [ -z "$CLOUD" ] && [ "$(env_get "$ENV_FILE" INVYOX_LICENCE_REQUIRED)" != false ]; then
  note "The setup wizard verifies the store's Software ID with InvyoX Cloud."
  printf "    InvyoX Cloud address (e.g. https://cloud.invyox.in; leave blank to set later): "; read -r CLOUD </dev/tty || CLOUD=""
  [ -n "$CLOUD" ] || warn "No InvyoX Cloud address: the setup wizard cannot verify the Software ID until INVYOX_CLOUD_URL is set in .env."
fi
[ -n "$CLOUD" ] && env_set "$ENV_FILE" INVYOX_CLOUD_URL "${CLOUD%/}"
if [ -n "$KEEP_BACKUPS" ]; then env_set "$ENV_FILE" INVENTO_BACKUP_KEEP "$KEEP_BACKUPS"; elif [ -z "$(env_get "$ENV_FILE" INVENTO_BACKUP_KEEP)" ]; then env_set "$ENV_FILE" INVENTO_BACKUP_KEEP 30; fi
[ -n "$BACKUP_COPY_DIR" ] && env_set "$ENV_FILE" INVENTO_BACKUP_COPY_DIR "$BACKUP_COPY_DIR"
[ -n "$BACKUP_TIME" ] || BACKUP_TIME=$(env_get "$ENV_FILE" INVENTO_BACKUP_TIME)
echo "${BACKUP_TIME:=21:00}" | grep -Eq '^([01]?[0-9]|2[0-3]):[0-5][0-9]$' || die "--backup-time must look like 21:00"
env_set "$ENV_FILE" INVENTO_BACKUP_TIME "$BACKUP_TIME"
LAN=$(lan_addresses)
[ -n "$LAN" ] && env_set "$ENV_FILE" TLS_HOSTS "$LAN"
HTTP=$(env_port http); HTTPS=$(env_port https)
ok "Settings saved in $ENV_FILE"

# A fresh install needs its ports free (another program, or an old developer copy of InVenTO)
if [ -z "$(compose ps --status running -q frontend 2>/dev/null)" ]; then
  for p in "$HTTP" "$HTTPS"; do
    lsof -nP -iTCP:"$p" -sTCP:LISTEN >/dev/null 2>&1 && die "Port $p is already used by another program. Close it, or run the installer with --http-port / --https-port set to free ports."
  done
fi

# ---------------------------------------------------------------- 4. images
step "Getting InVenTO $(echo "$VERSION" | cut -c1-12)"
TARS=$(ls "$PACKAGE_DIR"/images/*.tar 2>/dev/null || true)
if [ -n "$TARS" ]; then
  for t in $TARS; do
    note "Loading $(basename "$t") ..."
    docker load -q -i "$t" >/dev/null || die "Could not load $(basename "$t"). The package may be damaged; copy it again."
  done
else
  missing_images() { _m=""; for img in $(compose config --images); do docker image inspect "$img" >/dev/null 2>&1 || _m="$_m $img"; done; echo "$_m"; }
  PULL_OUT=$(compose pull -q 2>&1); PULL_RC=$?
  if [ $PULL_RC -ne 0 ] && [ -n "$(missing_images)" ] && echo "$PULL_OUT" | grep -Eqi 'denied|unauthorized|authentication required|forbidden|403' \
     && (: </dev/tty) 2>/dev/null; then
    REGISTRY=${PREFIX%%/*}; REGISTRY=${REGISTRY:-ghcr.io}
    note "The InVenTO images on $REGISTRY are private. Enter the username and read-only token InvyoX gave you."
    printf "    Username: "; read -r REG_USER </dev/tty
    printf "    Token: "; stty -echo </dev/tty; read -r REG_TOKEN </dev/tty; stty echo </dev/tty; echo
    printf '%s' "$REG_TOKEN" | docker login "$REGISTRY" -u "$REG_USER" --password-stdin || die "Signing in to the image registry failed. Check the username and token and run the installer again."
    unset REG_TOKEN
    PULL_OUT=$(compose pull -q 2>&1); PULL_RC=$?
  fi
  if [ $PULL_RC -ne 0 ]; then
    # Offline, or the registry is down: carry on if every image is already on this Mac
    MISSING=$(missing_images)
    if [ -n "$MISSING" ]; then echo "$PULL_OUT"; die "Could not download:$MISSING. Check the internet connection, or use the offline package."; fi
    warn "Could not check for newer images; using the ones already on this Mac."
  fi
fi
ok "Images ready"

# ---------------------------------------------------------------- 5. backup before updating
if [ "$IS_UPDATE" = 1 ] && database_running; then
  if [ "$SKIP_BACKUP" = 1 ]; then warn "Skipping the backup before updating (--skip-backup)."
  else
    step "Backing up the database before updating"
    B=$(backup_now -before-update) || die "The backup failed, so nothing was changed. Fix it, or run with --skip-backup."
    ok "Saved $B"
  fi
fi

# ---------------------------------------------------------------- 6. start
step "Starting InVenTO"
compose up -d --remove-orphans || die "InVenTO did not start. See: cd \"$ROOT\" && docker compose logs"
UP=0; END=$(( $(date +%s) + 240 ))
while [ "$(date +%s)" -lt "$END" ]; do
  curl -fs -m 5 "http://localhost:$HTTP/api/health" >/dev/null 2>&1 && { UP=1; break; }
  sleep 4
done
[ "$UP" = 1 ] || die "InVenTO started but is not answering on http://localhost:$HTTP/api/health. Check: cd \"$ROOT\" && docker compose logs backend"
ok "InVenTO is running"

# ---------------------------------------------------------------- 7. shop network
step "Checking the shop network"
if /usr/libexec/ApplicationFirewall/socketfilterfw --getglobalstate 2>/dev/null | grep -q enabled; then
  warn "The macOS firewall is on. If macOS asks whether Docker may accept incoming connections, click Allow,"
  warn "or other counters and phones can't reach InVenTO (System Settings > Network > Firewall > Options)."
else
  ok "Other devices on the shop network can connect"
fi

# ---------------------------------------------------------------- 8. daily backup + shortcut
step "Scheduling the daily backup"
BH=$(echo "$BACKUP_TIME" | cut -d: -f1 | sed 's/^0//'); BM=$(echo "$BACKUP_TIME" | cut -d: -f2 | sed 's/^0//')
PLIST="$HOME/Library/LaunchAgents/com.invento.backup.plist"
mkdir -p "$HOME/Library/LaunchAgents"
cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.invento.backup</string>
  <key>ProgramArguments</key><array><string>/bin/sh</string><string>$ROOT/scripts/backup.sh</string><string>--scheduled</string></array>
  <key>StartCalendarInterval</key><dict><key>Hour</key><integer>${BH:-21}</integer><key>Minute</key><integer>${BM:-0}</integer></dict>
  <key>StandardOutPath</key><string>$ROOT/logs/backup-launchd.log</string>
  <key>StandardErrorPath</key><string>$ROOT/logs/backup-launchd.log</string>
</dict></plist>
EOF
launchctl bootout "gui/$(id -u)/com.invento.backup" 2>/dev/null || true
if launchctl bootstrap "gui/$(id -u)" "$PLIST" 2>/dev/null || launchctl load -w "$PLIST" 2>/dev/null; then
  ok "Every day at $BACKUP_TIME (or when the Mac wakes, if it was asleep) into $ROOT/backups"
else
  warn "Could not schedule the backup. Run 'Backup now.command' regularly instead."
fi

cat > "$HOME/Desktop/InVenTO.webloc" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>URL</key><string>http://localhost:$HTTP/</string></dict></plist>
EOF
ok "Desktop shortcut: InVenTO"

# ---------------------------------------------------------------- done
printf "\n  ${C_GREEN}InVenTO is installed.${C_OFF}\n"
echo "    On this Mac:           http://localhost:$HTTP"
for ip in $(echo "$LAN" | tr ',' ' '); do
  case "$ip" in *[!0-9.]*) continue;; esac
  echo "    Other counters:        http://$ip:$HTTP"
  echo "    Phones (camera scan):  open http://$ip:$HTTP/secure.html once, then https://$ip:$HTTPS"
done
[ "$IS_UPDATE" = 1 ] || echo "    Next: the setup wizard opens - enter the Software ID and PIN from InvyoX."
echo "    Folder: $ROOT   (backups in $ROOT/backups)"
echo "    Tips: give this Mac a fixed IP address in the Wi-Fi router, and stop it sleeping while the shop is open"
echo "          (System Settings > Energy / Battery > Options: prevent automatic sleeping)."
cp "$LOG" "$ROOT/logs/install-$(date +%Y%m%d-%H%M).log" 2>/dev/null || true
[ "$NO_BROWSER" = 1 ] || open "http://localhost:$HTTP/"
exit 0
