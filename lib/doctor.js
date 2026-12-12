// `devmon doctor`: checks a DevMon setup and says what to fix. Each check returns
// { level: 'ok' | 'warn' | 'fail', what, detail, fix? }. Everything is read-only.
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

const onPath = (cmd, PATH = process.env.PATH || '') =>
  PATH.split(path.delimiter).some((d) => { try { fs.accessSync(path.join(d, cmd), fs.constants.X_OK); return true; } catch { return false; } });

// signed with DevMon's key when there is one (lib/auth.js); { locked } or { impostor } say why there is no answer
async function getJson(stateDir, port, p, ms = 1500) {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await require('./auth.js').client(stateDir, port)(p, { signal: ctl.signal });
    if (r.status === 401) return { locked: true };
    return r.ok ? await r.json() : null;
  } catch (e) { return e.code === 'not-devmon' ? { impostor: true } : e.code === 'locked' ? { locked: true } : e.code === 'no-key' ? { noKey: true } : null; } finally { clearTimeout(t); }
}

const portTaken = (port) => new Promise((res) => {
  const s = net.connect(port, '127.0.0.1', () => { s.end(); res(true); });
  s.on('error', () => res(false));
});

// without a key: a DevMon answers an unsigned question with "locked"; anything else on the port is another program
async function lockedDevMon(port) {
  try { const r = await fetch(`http://127.0.0.1:${port}/api/stats`, { signal: AbortSignal.timeout(1500) }); return r.status === 401 && (await r.json()).locked === true; } catch { return false; }
}
// a menu-bar app built before DevMon locked its API (lib/auth.js) has no signing in it; null = couldn't tell
function barSigns(target) {
  const bin = target.endsWith('.app') ? path.join(target, 'Contents/MacOS/DevMonBar') : target;
  try { return fs.readFileSync(bin).includes('X-DevMon-Auth'); } catch { return true; }
}
// the script a LaunchAgent plist or systemd unit runs (the path ending in server.js / DevMonBar)
function launchTarget(text) {
  const m = text.match(/<string>([^<]*(?:server\.js|DevMonBar(?:\.app)?))<\/string>/) || text.match(/^ExecStart=\S+\s+(\S*server\.js)/m);
  return m ? m[1] : null;
}

async function checks({ platform = process.platform, home = os.homedir(), stateDir, port, appDir, PATH, hooksStatus } = {}) {
  const out = [];
  const add = (level, what, detail, fix) => out.push({ level, what, detail, ...(fix ? { fix } : {}) });
  const linux = platform === 'linux';

  // Node
  const major = +process.versions.node.split('.')[0];
  if (major >= 20) add('ok', 'Node.js', `v${process.versions.node}`);
  else add('fail', 'Node.js', `v${process.versions.node} is too old`, 'Install Node.js 20 or newer');

  // system tools DevMon reads
  if (platform !== 'darwin' && !linux) add('fail', 'Platform', `${platform} isn't supported`, 'DevMon runs on macOS and Linux');
  const need = linux ? ['ps'] : ['ps', 'vm_stat', 'lsof'];
  const missing = need.filter((c) => !onPath(c, PATH));
  if (missing.length) add('fail', 'System tools', `missing: ${missing.join(', ')}`, linux ? 'Install procps' : 'These ship with macOS; check your PATH');
  else add('ok', 'System tools', need.join(', '));
  if (linux) {
    if (!fs.existsSync('/proc/meminfo')) add('fail', 'Memory readings', '/proc/meminfo not found');
    if (!onPath('ss', PATH) && !onPath('lsof', PATH)) add('fail', 'Port readings', 'neither ss nor lsof found', 'Install iproute2 (ss)');
    if (!onPath('notify-send', PATH)) add('warn', 'Notifications', 'notify-send not found, so no desktop notifications', 'Install libnotify-bin (Debian/Ubuntu) or libnotify');
    if (!onPath('journalctl', PATH) && !onPath('dmesg', PATH)) add('warn', 'Crash explanations', "can't read the kernel log (journalctl/dmesg)");
  }

  // config
  const cfgFile = path.join(stateDir, 'config.json');
  let cfg = null;
  if (!fs.existsSync(cfgFile)) add('ok', 'Settings', `${cfgFile} will be created on first start`);
  else {
    try { cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8')); add('ok', 'Settings', cfgFile); }
    catch (e) { add('fail', 'Settings', `${cfgFile} isn't valid JSON (${e.message})`, `Fix or delete it; DevMon recreates the defaults (a copy of your servers is lost if you delete it)`); }
  }

  // server
  const version = (() => { try { return require(path.join(appDir, 'package.json')).version; } catch { return null; } })();
  const stats = await getJson(stateDir, port, '/api/stats');
  if (stats && stats.mem) {
    if (version && stats.version && stats.version !== version) add('warn', 'Server', `running ${stats.version}, but this copy is ${version}`, linux ? 'systemctl --user restart devmon' : `launchctl kickstart -k gui/$(id -u)/local.devmon.server  (or quit and run devmon)`);
    else add('ok', 'Server', `running on port ${port}, ${stats.mem.freePct}% memory free`);
    // asked of the running server: Full Disk Access belongs to its Node, not to this terminal
    if (!linux) {
      const access = await getJson(stateDir, port, '/api/disk-map/access');
      if (access && access.needed) add('warn', 'Full Disk Access', "DevMon's Node can't read Desktop, Documents, Downloads or apps' data, so the disk map leaves them out (and macOS would ask about each one)",
        access.addTo === 'app' ? `macOS checks the app that started DevMon (${access.app}): give it Full Disk Access, or run devmon install so DevMon starts on its own and add ${access.node}`
          : `System Settings → Privacy & Security → Full Disk Access: add ${access.node}, then restart DevMon`);
      else if (access && access.granted === null) add('warn', 'Full Disk Access', "couldn't check whether DevMon's Node has it");
      else if (access) add('ok', 'Full Disk Access', 'granted: the disk map sees everything');
    }
  } else if (stats && stats.noKey && await lockedDevMon(port)) add('fail', 'Server', `DevMon is running, but its key isn't in ${path.join(stateDir, 'token')}`, 'It was started with another settings folder: point DEVMON_HOME at it, or restart DevMon');
  else if (stats && stats.impostor) add('fail', 'Server', `something other than DevMon answers on port ${port} (it couldn't prove it holds DevMon's key)`, `Find it with: lsof -nP -iTCP:${port} -sTCP:LISTEN, stop it, then start DevMon`);
  else if (stats && stats.locked) add('fail', 'Server', `DevMon is running but doesn't accept the key in ${path.join(stateDir, 'token')}`, 'It was started with another settings folder (DEVMON_HOME), or the key changed since: restart DevMon');
  else if (await portTaken(port)) add('fail', 'Server', `port ${port} is used by another program`, `Free it, or set "port" in ${cfgFile} (or PORT=…)`);
  else add('warn', 'Server', 'not running', 'Start it with: devmon');

  // start at login
  const unit = linux ? path.join(home, '.config', 'systemd', 'user', 'devmon.service') : path.join(home, 'Library', 'LaunchAgents', 'local.devmon.server.plist');
  if (!fs.existsSync(unit)) add('warn', 'Start at login', 'not set up', 'devmon install');
  else {
    const target = launchTarget(fs.readFileSync(unit, 'utf8'));
    if (target && !fs.existsSync(target)) add('fail', 'Start at login', `${path.basename(unit)} runs ${target}, which no longer exists`, 'Run devmon install again from where DevMon lives now');
    else add('ok', 'Start at login', unit);
  }
  if (!linux) {
    const bar = path.join(home, 'Library', 'LaunchAgents', 'local.devmon.bar.plist');
    if (fs.existsSync(bar)) {
      const target = launchTarget(fs.readFileSync(bar, 'utf8'));
      if (target && !fs.existsSync(target)) add('fail', 'Menu-bar icon', `the app at ${target} is missing`, 'devmon install (needs swiftc: xcode-select --install)');
      else if (target && !barSigns(target)) add('warn', 'Menu-bar icon', 'is from an older DevMon: it can\'t sign its requests, so it shows "isn\'t running"', 'devmon install');
      else add('ok', 'Menu-bar icon', 'installed');
    }
  }

  // coding agents
  const agents = hooksStatus || {};
  for (const [id, a] of Object.entries(agents)) {
    const on = a.guard || a.prompt || a.statusLine;
    if (a.missing && a.missing.length) add('fail', a.name, `hooks point at missing scripts: ${a.missing.join(', ')}`, `devmon hooks ${id}`);
    else if (on && !(a.guard && a.prompt)) add('warn', a.name, 'only partly connected', `devmon hooks ${id}`);
    else if (on && a.files === false) add('warn', a.name, 'its guard only watches shell commands: reconnect it so DevMon also checks file reads and edits', `devmon hooks ${id}`);
    else if (on) add('ok', a.name, `connected${id === 'codex' ? ' (trust the hooks once in Codex: /hooks)' : ''}`);
    else if (a.present) add('warn', a.name, 'installed but not connected to DevMon', `devmon hooks ${id}`);
  }
  if (cfg && cfg.guardClaude === false) add('warn', 'Agent guard', 'turned off in Settings');
  return out;
}

function print(list, color = process.stdout.isTTY) {
  const c = (n, t) => (color ? `\x1b[${n}m${t}\x1b[0m` : t);
  const icon = { ok: c(32, '✔'), warn: c(33, '!'), fail: c(31, '✖') };
  const lines = list.map((x) => `${icon[x.level]} ${x.what}: ${x.detail}${x.fix ? `\n    → ${x.fix}` : ''}`);
  const fails = list.filter((x) => x.level === 'fail').length, warns = list.filter((x) => x.level === 'warn').length;
  lines.push('', fails ? c(31, `${fails} problem(s) to fix`) : warns ? c(33, `No problems; ${warns} suggestion(s)`) : c(32, 'All good'));
  return lines.join('\n');
}

module.exports = { checks, print, launchTarget, onPath };
