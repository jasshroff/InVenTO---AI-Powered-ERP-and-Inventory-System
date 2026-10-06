# Shared helpers for the InVenTO macOS scripts (sourced, POSIX sh / bash 3.2 compatible).

# The folder holding docker-compose.yml (scripts/ lives inside it)
ROOT=$(cd "$(dirname "$0")/.." && pwd)

# Docker Desktop's CLI lives in one of these until its helper links /usr/local/bin/docker
PATH="$PATH:/usr/local/bin:/opt/homebrew/bin:$HOME/.docker/bin:/Applications/Docker.app/Contents/Resources/bin"
export PATH

if [ -t 1 ]; then C_CYAN='\033[36m'; C_GREEN='\033[32m'; C_YELLOW='\033[33m'; C_RED='\033[31m'; C_OFF='\033[0m'
else C_CYAN=''; C_GREEN=''; C_YELLOW=''; C_RED=''; C_OFF=''; fi
step() { printf "\n${C_CYAN}==> %s${C_OFF}\n" "$*"; }
ok()   { printf "    ${C_GREEN}OK${C_OFF}  %s\n" "$*"; }
note() { printf "    %s\n" "$*"; }
warn() { printf "    ${C_YELLOW}!   %s${C_OFF}\n" "$*"; }
die()  { printf "\n${C_RED}XX  %s${C_OFF}\n" "$*" >&2; exit 1; }

compose() { (cd "$ROOT" && docker compose "$@"); }
docker_running() { command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; }
wait_docker() {   # wait_docker <seconds>
  _end=$(( $(date +%s) + ${1:-300} ))
  while [ "$(date +%s)" -lt "$_end" ]; do docker_running && return 0; sleep 5; done
  return 1
}

# ---------- .env ----------
env_get() {   # env_get <file> <KEY>  -> value (empty if unset)
  [ -f "$1" ] || return 0
  K="$2" awk 'BEGIN { k = ENVIRON["K"] "=" } index($0, k) == 1 { v = substr($0, length(k) + 1) } END { if (v != "") print v }' "$1"
}
env_set() {   # env_set <file> <KEY> <value>  (values pass through ENVIRON, so \n in a PEM stays literal)
  [ -f "$1" ] || (umask 077; touch "$1")
  _tmp=$(mktemp)
  K="$2" V="$3" awk 'BEGIN { k = ENVIRON["K"]; v = ENVIRON["V"]; done = 0 }
    index($0, k "=") == 1 { print k "=" v; done = 1; next } { print }
    END { if (!done) print k "=" v }' "$1" > "$_tmp" && cat "$_tmp" > "$1"; rm -f "$_tmp"   # rewrite in place: keeps the file's 600 permissions
}
new_secret() { openssl rand -hex 48; }
env_port() {  # env_port http|https
  if [ "$1" = https ]; then _p=$(env_get "$ROOT/.env" INVENTO_HTTPS_PORT); echo "${_p:-5443}"
  else _p=$(env_get "$ROOT/.env" INVENTO_HTTP_PORT); echo "${_p:-5173}"; fi
}

# ---------- network: this Mac's addresses on the shop network, plus <name>.local ----------
lan_addresses() {
  _hosts=""
  _def=$(route -n get default 2>/dev/null | awk '/interface:/ { print $2 }')
  for i in $_def en0 en1 en2 en3; do
    ip=$(ipconfig getifaddr "$i" 2>/dev/null || true)
    case "$ip" in ''|169.254.*) ;; *) case ",$_hosts," in *",$ip,"*) ;; *) _hosts="$_hosts,$ip";; esac;; esac
  done
  name=$(scutil --get LocalHostName 2>/dev/null || true)
  [ -n "$name" ] && _hosts="$_hosts,$name.local"
  echo "$_hosts" | sed 's/^,//'
}

# ---------- backups ----------
backup_dir() { mkdir -p "$ROOT/backups"; echo "$ROOT/backups"; }
database_running() { [ -n "$(compose ps --status running -q mongodb 2>/dev/null)" ]; }

# backup_now [tag] -> prints the backup's path. Same format as mongodump --archive --gzip.
backup_now() {
  _dir=$(backup_dir)
  _name="invento-$(date +%Y%m%d-%H%M%S)${1:-}.archive.gz"
  compose exec -T mongodb mongodump --quiet --db invento --gzip "--archive=/tmp/$_name" || return 1
  compose cp "mongodb:/tmp/$_name" "$_dir/$_name" >/dev/null 2>&1; _rc=$?
  compose exec -T mongodb rm -f "/tmp/$_name" >/dev/null 2>&1
  [ $_rc -eq 0 ] && [ -s "$_dir/$_name" ] || return 1
  # Keep the store's settings next to the dumps: CONNECTOR_SECRET_KEY is needed to restore on a new Mac
  cp "$ROOT/.env" "$_dir/invento.env" && chmod 600 "$_dir/invento.env"
  echo "$_dir/$_name"
}

# restore_archive <file> : replaces the invento database with the archive (the whole database is dropped
# first, so collections created after the backup don't survive). Containers using the DB must be stopped.
restore_archive() {
  compose cp "$1" mongodb:/tmp/restore.archive.gz >/dev/null 2>&1 || return 1
  compose exec -T mongodb mongosh --quiet invento --eval 'db.dropDatabase()' >/dev/null || return 1
  compose exec -T mongodb mongorestore --quiet --gzip --archive=/tmp/restore.archive.gz '--nsInclude=invento.*'; _rc=$?
  compose exec -T mongodb rm -f /tmp/restore.archive.gz >/dev/null 2>&1
  return $_rc
}

prune_backups() {  # prune_backups <dir> <keep>
  [ -d "$1" ] || return 0
  ls -1t "$1"/invento-*.archive.gz 2>/dev/null | tail -n +"$(( ${2:-30} + 1 ))" | while IFS= read -r f; do rm -f "$f"; done
}
