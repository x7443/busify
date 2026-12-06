#!/usr/bin/env bash
# One command for the whole bar deploy, so there is a single step to approve.
#   bash tools/deploy.sh          quit, stage, install (the animations are inside the package), launch, then check
#   bash tools/deploy.sh check    only read the app's log lines and the screen
#   bash tools/deploy.sh fast     quit, write main.js + manifest + settings schema straight into the app folder, launch, check:
#                                 NO install. Seconds, not minutes.
#                                 Only for changes to src/scripts and src/appmeta. A new animation file or a first install needs the full deploy.
# Build the package first: powershell -NoProfile -ExecutionPolicy Bypass -File tools/pack.ps1
# Talks to the bar at $BAR (default 10.0.4.20, the USB address). One request at a time, with timeouts.
set -u
BAR="${BAR:-10.0.4.20}"
B="http://$BAR"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ID="$(grep -oE '"id"[[:space:]]*:[[:space:]]*"[^"]+"' "$ROOT/src/appmeta/manifest.json" | head -1 | sed -E 's/.*"([^"]+)"$/\1/')"
TGZ="$ROOT/dist/$ID.tgz"
MODE="${1:-all}"
step() { echo; echo "== $*"; }

check() {
  step "check: app log and screen"
  curl -s -m 20 -X POST "$B/api/log_dump" -o /dev/null
  curl -s -m 20 "$B/api/storage/read?path=/ext/log.txt" | grep -E "$ID\]|mg_error" | tail -14
  local f; f="$(mktemp)"
  if curl -s -m 10 "$B/api/screen?display=0" -o "$f"; then python -I "$ROOT/tools/screen.py" "$f"; fi
  rm -f "$f"
}

if [ "$MODE" = "check" ]; then check; exit 0; fi
if [ "$MODE" = "fast" ]; then
  step "fast: bar $BAR, app $ID (no install, no uploads)"
  curl -s -m 8 "$B/api/version" || { echo "bar not reachable"; exit 1; }; echo
  # The installed app lives in /ext/user_assets/$ID with its animations/ folder: they are there already or this will not work
  have="$(curl -s -m 20 "$B/api/storage/list?path=/ext/user_assets/$ID/animations" | grep -o '\.anim' | wc -l)"
  [ "$have" -gt 100 ] || { echo "only $have animation files on the bar: run the full deploy (bash tools/deploy.sh) first"; exit 1; }
  step "quit"
  curl -s -m 15 -X POST "$B/api/apps/quit" -w " HTTP %{http_code}
"; sleep 1
  step "write the app files"
  for rel in scripts/main.js appmeta/manifest.json appmeta/settings.json; do
    c="$(curl -s -m 30 -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/octet-stream' --data-binary "@$ROOT/src/$rel" "$B/api/storage/write?path=/ext/user_assets/$ID/$rel")"
    echo "$rel HTTP $c"
    [ "$c" = 200 ] || { echo "write failed: use the full deploy"; exit 1; }
  done
  step "launch"
  C="$(curl -s -m 20 -o /dev/null -w '%{http_code}' -X POST "$B/api/apps/launch?app_id=$ID")"
  echo "HTTP $C"
  [ "$C" = 200 ] || exit 1
  sleep 8
  check
  exit 0
fi
[ "$MODE" = "all" ] || { echo "usage: bash tools/deploy.sh [all|fast|check]"; exit 2; }
[ -f "$TGZ" ] || { echo "no package at $TGZ: run tools/pack.ps1 first"; exit 2; }

step "bar $BAR, app $ID, package $(basename "$TGZ") ($(wc -c < "$TGZ") bytes)"
curl -s -m 8 "$B/api/version" || { echo "bar not reachable"; exit 1; }; echo

step "quit (an install and the uploads fail while the app runs)"
curl -s -m 15 -X POST "$B/api/apps/quit" -w " HTTP %{http_code}\n"; sleep 1

step "stage"
R="$(curl -s -m 30 -X POST -H 'Content-Type: application/octet-stream' --data-binary "@$TGZ" "$B/api/apps/stage")"
KEY="$(echo "$R" | grep -oE '"install_key":[0-9]+' | grep -oE '[0-9]+')"
echo "$R" | grep -oE '"version":"[^"]+"' | head -1
[ -n "$KEY" ] || { echo "stage failed: $R"; exit 1; }

step "install"
C="$(curl -s -m 30 -o /dev/null -w '%{http_code}' -X POST "$B/api/apps/install?install_key=$KEY")"
echo "HTTP $C"
if [ "$C" != 200 ]; then
  echo "install failed. If it keeps answering 400 Bad Request, restart the bar itself and run this again."
  exit 1
fi

step "launch"
C="$(curl -s -m 20 -o /dev/null -w '%{http_code}' -X POST "$B/api/apps/launch?app_id=$ID")"
echo "HTTP $C"
[ "$C" = 200 ] || exit 1

sleep 20
check
