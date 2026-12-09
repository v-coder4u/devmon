#!/bin/sh
# Claude Code status line: memory %, this chat's size, running dev servers (from DevMon).
. "$(dirname "$0")/common.sh"
cat >/dev/null
curl -s --max-time 1 "$DEVMON/api/claude/statusline?pid=$(claude_pid)" || printf 'DevMon off'
