// Security, step 3: running programs that look like they shouldn't be there. Pure: the server reads processes,
// signatures and ports and passes them in. Built for developer machines, where most self-built programs are unsigned.
const path = require('path');
const { USUAL_HIDDEN } = require('./persistence.js');

// `ps -axo pid=,uid=,comm=` → [{ pid, uid, exe }]. On macOS comm is the name the process was started with
// (`./x`, `x`, or anything it chose), so it is only a claim: mergeProcs prefers the file lsof says it runs.
function parsePsComm(text) {
  const out = [];
  for (const l of String(text || '').split('\n')) {
    const m = l.match(/^\s*(\d+)\s+(\d+)\s+(\S.*)$/); // trailing spaces can be part of a path: kept
    if (m) out.push({ pid: +m[1], uid: +m[2], exe: m[3] });
  }
  return out;
}
// `lsof -nP -d txt -Fpn` → { pid: the file it runs } (the first txt entry of each process is its program)
function parseLsofTxt(text) {
  const out = {}; let pid = null;
  for (const l of String(text || '').split('\n')) {
    if (l[0] === 'p') pid = +l.slice(1);
    else if (l[0] === 'n' && pid != null && !(pid in out)) out[pid] = l.slice(1);
  }
  return out;
}
// ps list + lsof's real files → processes to judge. Without an lsof answer (other users' processes) the path ps
// reports is used and marked claimed; a bare name with no path can't be judged and is only counted.
function mergeProcs(ps, real) {
  const procs = []; let unknown = 0;
  for (const p of ps) {
    if (real[p.pid]) procs.push({ pid: p.pid, uid: p.uid, exe: real[p.pid] });
    else if (p.exe.startsWith('/')) procs.push({ pid: p.pid, uid: p.uid, exe: p.exe, claimed: true });
    else unknown++;
  }
  return { procs, unknown };
}

// Listening sockets open to the network: 127.x, ::1 and localhost only take connections from this machine.
const LOOPBACK = /^(127\.\d+\.\d+\.\d+|\[?::1\]?|localhost)$/i;
const addPort = (map, pid, addr) => { const i = addr.lastIndexOf(':'); const host = addr.slice(0, i), port = addr.slice(i + 1);
  if (!/^\d+$/.test(port) || LOOPBACK.test(host)) return; const s = (map[pid] ||= []); if (!s.includes(port)) s.push(port); };
// `lsof -nP -iTCP -sTCP:LISTEN -Fpn` → { pid: [ports open to the network] }
function listenersOf(text) {
  const map = {}; let pid = null;
  for (const l of String(text || '').split('\n')) { if (l[0] === 'p') pid = +l.slice(1); else if (l[0] === 'n' && pid != null) addPort(map, pid, l.slice(1)); }
  return map;
}
// `ss -Htlnp` → the same, on Linux
function listenersOfSs(text) {
  const map = {};
  for (const line of String(text || '').split('\n')) {
    const cols = line.trim().split(/\s+/), local = cols.find((c, i) => i >= 3 && /:\d+$/.test(c));
    if (local) for (const m of line.matchAll(/pid=(\d+)/g)) addPort(map, +m[1], local);
  }
  return map;
}
const MAC_OS = /^\/(System|usr\/(bin|sbin|libexec|lib)|bin|sbin|Library\/Apple)\//;
const LINUX_OS = /^\/(usr|bin|sbin|lib|lib32|lib64|libx32|snap)\//;
const HOMEBREW = /^\/(opt\/homebrew|usr\/local\/(Cellar|opt|Homebrew)|home\/linuxbrew\/\.linuxbrew)\//;
const TEMP = /^\/(private\/)?(tmp|var\/tmp)\//;
const USER_TMP = /^\/(private\/)?var\/folders\//; // the per-user $TMPDIR on macOS
const SYSTEM_NAMES = {
  darwin: new Set(['kernel_task', 'launchd', 'WindowServer', 'loginwindow', 'mds', 'mds_stores', 'mdworker', 'syslogd', 'coreaudiod', 'trustd', 'securityd',
    'distnoted', 'cfprefsd', 'softwareupdated', 'bluetoothd', 'sharingd', 'Finder', 'Dock', 'SystemUIServer', 'ControlCenter']),
  linux: new Set(['systemd', 'sshd', 'cron', 'crond', 'dbus-daemon', 'kworker', 'kthreadd', 'init', 'Xorg', 'gnome-shell', 'polkitd']),
};
const LEVELS = ['high', 'medium', 'low'];
const osPath = (exe, platform) => (platform === 'linux' ? LINUX_OS : MAC_OS).test(exe);
const inHome = (exe, home) => !!home && exe.startsWith(home + '/');
// hidden folders on the way to the program, other than the ones developer tools use every day
const oddHidden = (exe, home) => inHome(exe, home) && path.relative(home, exe).split('/').slice(0, -1).some((s) => s.startsWith('.') && !USUAL_HIDDEN.has(s));

// Worth asking codesign about: not part of the OS, not in home (self-built tools), not Homebrew's, not a go run build
function needsSignature(exe, home, platform) {
  if (platform === 'linux') return false;
  return !osPath(exe, platform) && !inHome(exe, home) && !HOMEBREW.test(exe) && !exe.includes('/go-build') && !exe.startsWith('/System/Volumes/Preboot/Cryptexes/');
}

// { exe, deleted, signature (undefined = not checked), listening: [ports], home, platform } → { level, reasons }
function judgeProgram(p) {
  const exe = String(p.exe || ''), home = p.home || '', platform = p.platform || process.platform;
  const reasons = []; let level = null;
  const add = (lv, why) => { reasons.push(why); if (!level || LEVELS.indexOf(lv) < LEVELS.indexOf(level)) level = lv; };
  if (TEMP.test(exe)) add('high', 'runs from a temporary folder, where installed programs never live');
  if (home && exe.startsWith(path.join(home, 'Downloads') + '/')) add('high', 'runs straight from your Downloads folder');
  const names = SYSTEM_NAMES[platform === 'linux' ? 'linux' : 'darwin'];
  if (names.has(path.basename(exe)) && !osPath(exe, platform) && !exe.startsWith('/System/Volumes/Preboot/Cryptexes/'))
    add('high', `is named like part of ${platform === 'linux' ? 'the system' : 'macOS'} (${path.basename(exe)}) but isn't one of its programs`);
  if (oddHidden(exe, home)) add('medium', 'runs from a hidden folder');
  if (p.deleted) add('medium', 'its program file was deleted after it started (normal right after an update or rebuild: restart it; malware also does this to hide)');
  const sig = p.signature;
  if (sig && !sig.signed && !(sig.adhoc && HOMEBREW.test(exe)) && needsSignature(exe, home, platform))
    add('medium', sig.adhoc ? 'is not signed by a known developer' : 'is not signed');
  if (level && p.listening && p.listening.length) {
    reasons.push(`accepts connections from the network (port ${p.listening.slice(0, 3).join(', ')})`);
    level = LEVELS[Math.max(0, LEVELS.indexOf(level) - 1)];
  }
  return { level, reasons };
}

module.exports = { parsePsComm, parseLsofTxt, mergeProcs, listenersOf, listenersOfSs, judgeProgram, needsSignature, SYSTEM_NAMES };
