#!/bin/sh
# PreToolUse hook (Bash): DevMon may refuse heavy commands (builds, test suites) when memory is low.
# If DevMon isn't running, this prints nothing and the command goes ahead.
. "$(dirname "$0")/common.sh"
curl -s --max-time 2 -X POST -H 'X-DevMon: 1' -H 'Content-Type: application/json' --data-binary @- "$DEVMON/api/claude/pretool?pid=$(claude_pid)" 2>/dev/null
exit 0
