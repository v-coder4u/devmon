# Finds the pid of the agent process (Claude Code or Codex) that ran this script (walks up the parent chain); 0 if not found.
claude_pid() {
  p=$PPID; i=0
  while [ $i -lt 6 ] && [ -n "$p" ] && [ "$p" -gt 1 ] 2>/dev/null; do
    case "$(ps -o comm= -p "$p" 2>/dev/null)" in *claude*|*codex*) echo "$p"; return;; esac
    p=$(ps -o ppid= -p "$p" 2>/dev/null | tr -d ' '); i=$((i+1))
  done
  echo 0
}
DEVMON=${DEVMON:-http://127.0.0.1:7777}
