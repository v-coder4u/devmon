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

# ---------- talking to DevMon: signed, and only believed when it proves it is DevMon ----------
# Requests are signed with DevMon's hook key (good only for these hooks' three routes); the answer must carry
# DevMon's proof, so a program that took the port while DevMon was down can't refuse commands, approve them or put
# words in the agent's prompt. The key is read by perl from its file and never passed on a command line (other
# accounts can list those). No key, no perl, no proof: the hook acts as if DevMon were off.
HOOK_DIR=$(cd "$(dirname "$0")" 2>/dev/null && pwd)
# the same places the server keeps its settings (DEVMON_HOME, next to the app for older installs, else ~/.devmon)
devmon_key_file() {
  if [ -n "$DEVMON_HOOK_KEY_FILE" ]; then echo "$DEVMON_HOOK_KEY_FILE"
  elif [ -n "$DEVMON_HOME" ]; then echo "$DEVMON_HOME/hook-key"
  elif [ -f "$HOOK_DIR/../config.json" ]; then echo "$HOOK_DIR/../hook-key"
  else echo "$HOME/.devmon/hook-key"; fi
}
# HMAC-SHA256 of $2 with the key in file $1, as hex
devmon_hmac() {
  perl -MDigest::SHA=hmac_sha256_hex -e 'open(my $f, "<", $ARGV[0]) or exit 1; my $k = <$f>; defined $k or exit 1; $k =~ s/\s+//g; length $k or exit 1; print hmac_sha256_hex($ARGV[1], $k)' "$1" "$2" 2>/dev/null
}
# devmon_call METHOD PATH [curl options...]: prints DevMon's answer, or nothing and fails
devmon_call() {
  m=$1; p=$2; shift 2
  kf=$(devmon_key_file); [ -r "$kf" ] || return 1
  command -v perl >/dev/null 2>&1 || return 1
  ts=$(date +%s); n=$(od -An -tx1 -N16 /dev/urandom 2>/dev/null | tr -d ' \n')
  [ ${#n} -eq 32 ] || return 1
  sig=$(devmon_hmac "$kf" "$ts.$n.$m.$p"); [ -n "$sig" ] || return 1
  hdr=$(mktemp 2>/dev/null) || return 1
  out=$(curl -s --max-time "${DEVMON_TIMEOUT:-2}" -D "$hdr" -X "$m" -H "X-DevMon-Auth: v1.$ts.$n.$sig" "$@" "$DEVMON$p" 2>/dev/null)
  got=$(tr -d '\r' < "$hdr" | sed -n 's/^[Xx]-[Dd][Ee][Vv][Mm][Oo][Nn]-[Pp][Rr][Oo][Oo][Ff]: *//p' | tail -n 1); rm -f "$hdr"
  [ -n "$got" ] && [ "$got" = "$(devmon_hmac "$kf" "proof.$n")" ] || return 1
  printf '%s' "$out"
}
