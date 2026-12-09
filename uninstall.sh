#!/bin/sh
# Removes DevMon from login items (server + menu-bar icon). Files in devmon/ stay.
if [ "$(uname)" = "Linux" ]; then exec node "$(cd "$(dirname "$0")" && pwd)/bin/devmon.js" uninstall; fi
for L in local.devmon.server local.devmon.bar; do
  launchctl bootout "gui/$(id -u)/$L" 2>/dev/null
  rm -f "$HOME/Library/LaunchAgents/$L.plist"
done
pkill -f "DevMonBar.app/Contents/MacOS/DevMonBar" 2>/dev/null # started through open, so it outlives its login item
node "$(dirname "$0")/claude/install-hooks.js" all --remove 2>/dev/null
echo "DevMon will no longer start at login."
