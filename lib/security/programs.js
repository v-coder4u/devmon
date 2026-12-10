// Security, step 3: running programs that look like they shouldn't be there. Pure: the server reads processes,
// signatures and ports and passes them in. Built for developer machines, where most self-built programs are unsigned.
const path = require('path');
const { USUAL_HIDDEN } = require('./persistence.js');

// `ps -axo pid=,uid=,comm=` (macOS: comm is the full program path, spaces kept) → [{ pid, uid, exe }]
function parsePsComm(text) {
  const out = [];
  for (const l of String(text || '').split('\n')) {
    const m = l.match(/^\s*(\d+)\s+(\d+)\s+(\/.*?)\s*$/); // only real program paths (kernel threads have none)
    if (m) out.push({ pid: +m[1], uid: +m[2], exe: m[3] });
  }
  return out;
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

module.exports = { parsePsComm, judgeProgram, needsSignature, SYSTEM_NAMES };
