#!/bin/sh
# Start DevMon in the background (if it isn't running) and open it.
exec node "$(dirname "$0")/bin/devmon.js" start
