#!/bin/sh
# When you send a message (Claude Code / Codex UserPromptSubmit, Gemini CLI BeforeAgent):
# when memory is low, adds a short note so the agent avoids heavy work.
# $1 = agent (claude, codex or gemini; default claude). If DevMon isn't running, nothing is added.
. "$(dirname "$0")/common.sh"
AGENT=${1:-claude}
OUT=$(curl -s --max-time 2 -X POST -H 'X-DevMon: 1' -H 'Content-Type: application/json' --data-binary @- "$DEVMON/api/claude/prompt?pid=$(claude_pid)&agent=$AGENT" 2>/dev/null)
if [ -n "$OUT" ]; then printf '%s' "$OUT"; elif [ "$AGENT" = gemini ]; then printf '{}'; fi
exit 0
