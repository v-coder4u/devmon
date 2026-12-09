#!/bin/sh
# Start DevMon in the background (if it isn't running) and open it.
cd "$(dirname "$0")"
lsof -tiTCP:7777 -sTCP:LISTEN >/dev/null || nohup node server.js >/tmp/devmon.log 2>&1 &
sleep 1; open http://localhost:7777
