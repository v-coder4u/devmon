// Linux versions of DevMon's macOS-specific readings. The parse* functions take plain text
// (from /proc or a command) so they can be tested anywhere; the rest read the live system.
const fs = require('fs');
const path = require('path');

// /proc/meminfo → the same shape server.js builds from vm_stat on macOS
function parseMeminfo(text) {
  const kb = {};
  for (const line of text.split('\n')) { const m = line.match(/^(\w+(?:\(\w+\))?):\s+(\d+)/); if (m) kb[m[1]] = +m[2] * 1024; }
  const total = kb.MemTotal || 0;
  const available = kb.MemAvailable ?? ((kb.MemFree || 0) + (kb.Cached || 0) + (kb.Buffers || 0));
  const cached = Math.max(0, (kb.Cached || 0) + (kb.Buffers || 0) + (kb.SReclaimable || 0) - (kb.Shmem || 0));
  return {
    total, used: Math.max(0, total - available),
    app: kb.AnonPages || 0,
    wired: (kb.SUnreclaim || 0) + (kb.KernelStack || 0) + (kb.PageTables || 0),
    compressed: kb.Zswap || 0, compressedStored: kb.Zswapped || 0,
    cached,
    swapTotal: kb.SwapTotal || 0, swapUsed: Math.max(0, (kb.SwapTotal || 0) - (kb.SwapFree || 0)),
    // macOS reports a "free percentage"; MemAvailable / MemTotal is Linux's closest equivalent
    freePct: total ? Math.round((100 * available) / total) : -1,
  };
}
function memory() {
  const mem = parseMeminfo(fs.readFileSync('/proc/meminfo', 'utf8'));
  if (process.env.DEVMON_SIMULATE_FREE) mem.freePct = +process.env.DEVMON_SIMULATE_FREE;
  return mem;
}

// `ss -Htlnp` → { pid: ['3000', …] }. Only your own processes show a pid without root, which is all DevMon needs.
function parseSs(text) {
  const map = {};
  for (const line of text.split('\n')) {
    const cols = line.trim().split(/\s+/);
    if (cols.length < 4) continue;
    const local = cols.find((c, i) => i >= 3 && /:\d+$/.test(c));
    if (!local) continue;
    const port = local.split(':').pop();
    for (const m of line.matchAll(/pid=(\d+)/g)) (map[m[1]] ||= new Set()).add(port);
  }
  for (const k in map) map[k] = [...map[k]];
  return map;
}

function cwdOf(pid) {
  try { return fs.readlinkSync(`/proc/${pid}/cwd`); } catch { return ''; }
}

// Kernel OOM-killer lines (journalctl -k or dmesg) → the pids it killed
function parseOomKills(text) {
  const out = [];
  for (const line of text.split('\n')) {
    const m = line.match(/(?:Out of memory|Memory cgroup out of memory|oom-kill|oom_reaper).*?(?:Killed process|reaped process)\s+(\d+)\s+\(([^)]*)\)/i);
    if (m) out.push({ pid: +m[1], name: m[2], line: line.trim().slice(0, 260) });
  }
  return out;
}

// ps on Linux (procps): BSD-style -ax mixes badly with -o here, so use -e; uid instead of user (names get truncated)
const PS_ARGS = ['-e', '-ww', '-o', 'pid=,ppid=,pgid=,rss=,%cpu=,etime=,uid=,args='];

// caches in the XDG locations Linux tools use (macOS ones live under ~/Library)
const HOME_CACHES = [
  ['.cache/yarn', 'Yarn cache'], ['.local/share/pnpm/store', 'pnpm store'], ['.cache/pip', 'pip cache'], ['.cache/go-build', 'Go build cache'],
  ['.cache/ms-playwright', 'Playwright browsers'], ['.cache/google-chrome', 'Chrome cache'], ['.cache/chromium', 'Chromium cache'],
  ['.cache/BraveSoftware', 'Brave cache'], ['.cache/microsoft-edge', 'Edge cache'], ['.cache/mozilla/firefox', 'Firefox cache'], ['.cache/Homebrew', 'Homebrew downloads'],
  ['.cache/composer', 'Composer cache'], ['.cache/deno', 'Deno cache'], ['.cache/JetBrains', 'JetBrains IDE caches'],
];

// systemd user service, the Linux counterpart of the macOS LaunchAgent
function systemdUnit(node, serverJs, stateDir) {
  return `[Unit]
Description=DevMon memory guard
After=default.target

[Service]
ExecStart=${node} ${serverJs}
Restart=always
RestartSec=3
Environment=DEVMON_SUPERVISED=1
Environment=DEVMON_HOME=${stateDir}
StandardOutput=append:${path.join(stateDir, 'logs', 'server.log')}
StandardError=append:${path.join(stateDir, 'logs', 'server.log')}

[Install]
WantedBy=default.target
`;
}

module.exports = { parseMeminfo, memory, parseSs, cwdOf, parseOomKills, PS_ARGS, HOME_CACHES, systemdUnit };
