#!/bin/sh
# Claude Code status line: memory %, this chat's size, running dev servers (from DevMon).
. "$(dirname "$0")/common.sh"
cat >/dev/null
DEVMON_TIMEOUT=1 devmon_call GET "/api/claude/statusline?pid=$(claude_pid)" || printf 'DevMon off'
