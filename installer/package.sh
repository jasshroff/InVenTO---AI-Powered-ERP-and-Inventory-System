#!/bin/bash
# Builds the InVenTO installer packages you hand to stores (run on your own machine, not the client's).
#
#   ./installer/package.sh                                  # newest image CD published, online packages
#   ./installer/package.sh --version <commit-sha> --cloud-url https://cloud.invyox.in --cloud-key-file invyox-signing.pub.pem
#   ./installer/package.sh --offline                        # also bundle the images (no internet / slow internet at the store)
#
# Output: installer/dist/InVenTO-<version>-windows.zip and InVenTO-<version>-mac.zip. Unzip on the
# store PC and double-click "Install InVenTO". Online packages pull the images from the registry
# (private: the store needs a read-only token, see installer/README.md); offline ones carry them.
#
# Options:
#   --version SHA        image tag to install (default: the commit of the last successful CD run)
#   --prefix PREFIX      image name prefix (default ghcr.io/jasshroff/invento -> ...-backend, -frontend, -ai-service)
#   --cloud-url URL      InvyoX Cloud origin baked into the package (setup wizard verifies Software IDs there)
#   --cloud-key-file F   InvyoX command-signing public key (PEM) to pin on every store
#   --tz ZONE            store time zone for new installs (default Asia/Kolkata)
#   --offline            include the images: Windows gets linux/amd64, Mac gets --mac-arch
#   --mac-arch ARCH      arm64 (Apple silicon, default) or amd64 (Intel Macs) for --offline
#   --only windows|mac   build just one package
set -euo pipefail
cd "$(dirname "$0")"
HERE=$(pwd)

VERSION=""; PREFIX="ghcr.io/jasshroff/invento"; CLOUD_URL=""; CLOUD_KEY_FILE=""; TZ_DEFAULT="Asia/Kolkata"
OFFLINE=0; MAC_ARCH="arm64"; ONLY=""
while [ $# -gt 0 ]; do
  case "$1" in
    --version) VERSION="$2"; shift 2;;
    --prefix) PREFIX="$2"; shift 2;;
    --cloud-url) CLOUD_URL="${2%/}"; shift 2;;
    --cloud-key-file) CLOUD_KEY_FILE="$2"; shift 2;;
    --tz) TZ_DEFAULT="$2"; shift 2;;
    --offline) OFFLINE=1; shift;;
    --mac-arch) MAC_ARCH="$2"; shift 2;;
    --only) ONLY="$2"; shift 2;;
    -h|--help) sed -n '2,23p' "$0"; exit 0;;
    *) echo "Unknown option: $1 (see --help)" >&2; exit 1;;
  esac
done
case "$MAC_ARCH" in arm64|amd64) ;; *) echo "--mac-arch must be arm64 or amd64" >&2; exit 1;; esac

if [ -z "$VERSION" ]; then
  VERSION=$(gh run list --workflow CD --status success --limit 1 --json headSha -q '.[0].headSha' 2>/dev/null || true)
  [ -n "$VERSION" ] || { echo "Couldn't find a successful CD run (gh). Pass --version <commit-sha>." >&2; exit 1; }
  echo "Using the last successful CD build: $VERSION"
fi
SHORT=$(echo "$VERSION" | cut -c1-7)
SERVICES="backend ai-service frontend"

echo "Checking the images exist in the registry..."
for s in $SERVICES; do
  if ! docker buildx imagetools inspect "$PREFIX-$s:$VERSION" >/dev/null 2>&1; then
    echo "  ! Could not find $PREFIX-$s:$VERSION (not published, or you are not logged in: docker login ${PREFIX%%/*})." >&2
    [ "$OFFLINE" = 1 ] && exit 1
  fi
done

KEY_LINE=""
if [ -n "$CLOUD_KEY_FILE" ]; then
  grep -q 'BEGIN PUBLIC KEY' "$CLOUD_KEY_FILE" || { echo "$CLOUD_KEY_FILE is not a PEM public key" >&2; exit 1; }
  KEY_LINE=$(awk 'BEGIN { ORS = "" } { sub(/\r$/, ""); if (NR > 1) print "\\n"; print }' "$CLOUD_KEY_FILE")   # one line, \n escapes
fi
[ -n "$CLOUD_URL" ] || echo "  ! No --cloud-url: the installer will ask for the InvyoX Cloud address at each store."

DIST="$HERE/dist"
mkdir -p "$DIST"

write_defaults() {  # write_defaults <file>
  cat > "$1" <<EOF
# Written by installer/package.sh on $(date -u +%Y-%m-%dT%H:%MZ). The installer copies these into .env;
# per-store secrets are generated on the store PC and never appear in this file.
INVENTO_IMAGE_PREFIX=$PREFIX
INVENTO_VERSION=$VERSION
INVYOX_CLOUD_URL=$CLOUD_URL
INVYOX_CLOUD_PUBLIC_KEY=$KEY_LINE
TZ=$TZ_DEFAULT
EOF
}

save_images() {  # save_images <dir> <amd64|arm64>
  local img file   # local: build() calls this and has its own $name
  mkdir -p "$1"
  for img in "mongo:7.0" $(for s in $SERVICES; do echo "$PREFIX-$s:$VERSION"; done); do
    file=$(echo "$img" | sed 's|.*/||; s|:.*||')
    echo "  pulling $img (linux/$2)"
    docker pull -q --platform "linux/$2" "$img" >/dev/null
    echo "  saving  images/$file.tar"
    docker save --platform "linux/$2" -o "$1/$file.tar" "$img"
  done
}

build() {  # build windows|mac
  local os=$1 name="InVenTO-$SHORT-$1"
  local dir="$DIST/$name"
  echo ""; echo "Building $name"
  rm -rf "$dir" "$DIST/$name.zip"
  mkdir -p "$dir/scripts"
  cp "$HERE/docker-compose.yml" "$HERE/README.md" "$dir/"
  write_defaults "$dir/defaults.env"
  if [ "$os" = windows ]; then
    cp "$HERE"/windows/*.cmd "$dir/"
    cp "$HERE"/windows/scripts/*.ps1 "$dir/scripts/"
    # Windows tools expect CRLF in the text files people may open in Notepad
    perl -pi -e 's/\r?\n/\r\n/' "$dir/defaults.env"
    [ "$OFFLINE" = 1 ] && save_images "$dir/images" amd64
  else
    cp "$HERE"/mac/*.command "$dir/"
    cp "$HERE"/mac/scripts/*.sh "$dir/scripts/"
    chmod +x "$dir"/*.command "$dir"/scripts/*.sh
    [ "$OFFLINE" = 1 ] && save_images "$dir/images" "$MAC_ARCH"
  fi
  (cd "$DIST" && zip -qrX "$name.zip" "$name")
  rm -rf "$dir"
  echo "  -> $DIST/$name.zip ($(du -h "$DIST/$name.zip" | cut -f1 | tr -d ' '))"
}

[ -z "$ONLY" ] || [ "$ONLY" = windows ] && build windows
[ -z "$ONLY" ] || [ "$ONLY" = mac ] && build mac
echo ""
echo "Done. Unzip on the store PC and double-click \"Install InVenTO\" (see installer/README.md)."
