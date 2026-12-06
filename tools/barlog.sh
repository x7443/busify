#!/bin/bash
# The bar's console: the app's log lines (ANSI colours removed). Usage:
#   bash tools/barlog.sh          print the last 40 Busify lines once
#   bash tools/barlog.sh -f       keep printing new lines (refreshes every 3 s, Ctrl+C to stop)
# BAR=127.0.0.1:8640 for the emulator (default is the real bar over USB). Never use both bars in one test.
B=${BAR:-10.0.4.20}
dump() { curl -s -m 20 -X POST "http://$B/api/log_dump" -o /dev/null; curl -s -m 20 "http://$B/api/storage/read?path=/ext/log.txt" | sed 's/\x1b\[[0-9;]*m//g' | grep -E "app.dacreator.busify\]|mg_error|Inactivity"; }
if [ "$1" = "-f" ]; then
  last=""
  while true; do
    out=$(dump)
    if [ -z "$last" ]; then echo "$out" | tail -40; else echo "$out" | awk -v l="$last" 'f{print} index($0,l){f=1}'; fi
    n=$(echo "$out" | tail -1); [ -n "$n" ] && last="$n"
    sleep 3
  done
else
  dump | tail -40
fi
