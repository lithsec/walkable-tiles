#!/usr/bin/env bash
# Download a validated PBF + ownership polygon, or verify an artifact from another runner.
# Usage: download-source.sh <pbf-url> <directory> [--verify]
set -euo pipefail
URL="${1:?PBF URL required}"
DEST="${2:?source directory required}"
MODE="${3:-download}"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"

validate() {
  case "$1" in
    pbf) osmium fileinfo -F pbf --extended "$2" >/dev/null 2>&1 ;;
    poly) node "$SCRIPT_DIR/source-manifest.mjs" poly "$2" ;;
  esac
}

if [ "$MODE" = --verify ]; then
  node "$SCRIPT_DIR/source-manifest.mjs" verify "$DEST" "$URL"
  exit
fi
[ "$MODE" = download ] || { echo "Unknown mode: $MODE" >&2; exit 1; }
mkdir -p "$DEST"
# Never leave an old manifest certifying a partially refreshed pair.
rm -f "$DEST/source.json"

download() {
  local url="$1" target="$2" kind="$3" attempt rc transfer_timeout=1200
  if [ "$kind" = poly ]; then transfer_timeout=60; fi
  for attempt in 1 2 3; do
    echo "[source] $kind attempt $attempt: $url"
    rc=0
    # Bound connect, stalled transfers, and total transfer time separately. The outer
    # loop owns retries, including connection errors and HTTP 200 HTML interstitials.
    curl -fsSL --connect-timeout 20 --max-time "$transfer_timeout" --speed-limit 1024 --speed-time 60 \
      "$url" -o "$target.part" || rc=$?
    if [ "$rc" = 0 ] && validate "$kind" "$target.part"; then
      mv "$target.part" "$target"
      return 0
    fi
    rm -f "$target.part"
    echo "[source] $kind failed (curl exit $rc; invalid content if zero)" >&2
    # A write failure is local (e.g. disk full), not a reason to download again.
    if [ "$rc" = 23 ]; then return 1; fi
    if [ "$attempt" -lt 3 ]; then sleep $((attempt * 15 + RANDOM % 15)); fi
  done
  echo "[source] exhausted retries for $kind: $url" >&2
  return 1
}

download "$URL" "$DEST/in.osm.pbf" pbf
download "${URL%-latest.osm.pbf}.poly" "$DEST/slice.poly" poly
node "$SCRIPT_DIR/source-manifest.mjs" create "$DEST" "$URL"
echo "[source] validated PBF and ownership polygon ready"
