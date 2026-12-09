#!/bin/sh
# UserPromptSubmit hook: when memory is low, adds a short note so Claude avoids heavy work.
. "$(dirname "$0")/common.sh"
curl -s --max-time 2 -X POST -H 'X-DevMon: 1' -H 'Content-Type: application/json' --data-binary @- "$DEVMON/api/claude/prompt?pid=$(claude_pid)" 2>/dev/null
exit 0
