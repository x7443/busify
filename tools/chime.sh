#!/usr/bin/env bash
# Plays the "all done" chime on the bar. Run by hand at the end of the work: it is not part of the app or of deploy.sh.
# Makes sure the bar's volume is at full (silently), then plays a stock sound.
# Usage: bash tools/chime.sh
BAR="${BAR:-10.0.4.20}"
B="http://$BAR"
v="$(curl -s -m 10 "$B/api/audio/volume" | grep -oE '[0-9]+' | head -1)"
if [ "${v:-100}" != "100" ]; then
  curl -s -m 10 -X POST "$B/api/audio/volume?volume=100&silent=1" -o /dev/null
  echo "bar volume was $v, set to 100"
fi
curl -s -m 15 -X POST -H 'Content-Type: application/json' \
  -d '{"application_name":"app.dacreator.busify","stock_path":"shared/sounds/calendar_event_starts.snd"}' \
  -w ' chime HTTP %{http_code}\n' "$B/api/audio/play"
