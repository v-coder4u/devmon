#!/bin/sh
# Removes DevMon from login items (server + menu-bar icon). Files in devmon/ stay.
for L in local.devmon.server local.devmon.bar; do
  launchctl bootout "gui/$(id -u)/$L" 2>/dev/null
  rm -f "$HOME/Library/LaunchAgents/$L.plist"
done
node "$(dirname "$0")/claude/install-hooks.js" --remove 2>/dev/null
echo "DevMon will no longer start at login."
