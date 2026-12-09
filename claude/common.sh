# Finds the pid of the Claude Code process that ran this script (walks up the parent chain).
claude_pid() {
  p=$PPID; i=0
  while [ $i -lt 6 ] && [ -n "$p" ] && [ "$p" -gt 1 ] 2>/dev/null; do
    case "$(ps -o comm= -p "$p" 2>/dev/null)" in *claude*) echo "$p"; return;; esac
    p=$(ps -o ppid= -p "$p" 2>/dev/null | tr -d ' '); i=$((i+1))
  done
  echo 0
}
DEVMON=${DEVMON:-http://127.0.0.1:7777}
