#!/bin/sh
# When you send a message (Claude Code / Codex UserPromptSubmit, Gemini CLI BeforeAgent):
# when memory is low, adds a short note so the agent avoids heavy work.
# $1 = agent (claude, codex or gemini; default claude). If DevMon isn't running, nothing is added.
. "$(dirname "$0")/common.sh"
AGENT=${1:-claude}
OUT=$(devmon_call POST "/api/claude/prompt?pid=$(claude_pid)&agent=$AGENT" -H 'X-DevMon: 1' -H 'Content-Type: application/json' --data-binary @-)
if [ -n "$OUT" ]; then printf '%s' "$OUT"; elif [ "$AGENT" = gemini ]; then printf '{}'; fi
exit 0
