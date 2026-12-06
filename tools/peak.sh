#!/bin/bash
# Emulator only: fresh app run, lyrics on, run N seconds, quit, print the heap peak line. Usage: bash tools/peak.sh [seconds]
B=127.0.0.1:8640; ID=app.dacreator.busify; N=${1:-100}
curl -s -m 10 -X POST "http://$B/api/apps/quit" >/dev/null; sleep 2
curl -s -m 10 -X POST "http://$B/api/apps/launch?app_id=$ID" >/dev/null; sleep 8
"$LOCALAPPDATA/busy-emulator/busy-emulator.exe" press start --hold >/dev/null 2>&1; sleep $N
curl -s -m 10 -X POST "http://$B/api/apps/quit" >/dev/null; sleep 3
curl -s -m 10 -X POST "http://$B/api/log_dump" >/dev/null
curl -s -m 15 "http://$B/api/storage/read?path=/ext/log.txt" | grep -a "heap peak\|lyrics on\|lyrics [0-9]* lines\|lyParse" | tail -5 | cut -c1-170
