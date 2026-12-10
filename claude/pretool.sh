#!/bin/sh
# Before a shell command or file read/edit (Claude Code PreToolUse, Codex PreToolUse, Gemini CLI BeforeTool):
# DevMon asks about or refuses risky actions (downloaded code, keys, uploads, wipes…), and heavy commands
# (builds, test suites) when memory is low.
# $1 = agent (claude, codex or gemini; default claude). If DevMon isn't running, the command goes ahead.
. "$(dirname "$0")/common.sh"
AGENT=${1:-claude}
OUT=$(curl -s --max-time 2 -X POST -H 'X-DevMon: 1' -H 'Content-Type: application/json' --data-binary @- "$DEVMON/api/claude/pretool?pid=$(claude_pid)&agent=$AGENT" 2>/dev/null)
# Gemini CLI wants JSON on stdout every time; "{}" means carry on
if [ -n "$OUT" ]; then printf '%s' "$OUT"; elif [ "$AGENT" = gemini ]; then printf '{}'; fi
exit 0
