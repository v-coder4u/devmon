#!/usr/bin/env node
// devmon            start DevMon in the background (if needed) and open the dashboard
// devmon run        run the server in this terminal
// devmon install    start at login + menu-bar icon (+ hooks for the coding agents you have)
// devmon uninstall  undo install
// devmon hooks [claude|codex|gemini|all]   connect a coding agent (default claude; add --remove to disconnect)
// devmon status [--json]            memory, dev servers and agent sessions in the terminal
// devmon guard [--check] -- <cmd>   run <cmd> only if memory allows (exit 2 if held back; --force skips the check)
// devmon doctor [--json]            check the setup and say what to fix
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const { spawn, execFileSync } = require('child_process');

const APP = path.resolve(__dirname, '..');
const STATE = process.env.DEVMON_HOME || (fs.existsSync(path.join(APP, 'config.json')) ? APP : path.join(os.homedir(), '.devmon'));
const PORT = +process.env.PORT || (() => { try { return +JSON.parse(fs.readFileSync(path.join(STATE, 'config.json'), 'utf8')).port; } catch { return 0; } })() || 7777;
const URL = `http://localhost:${PORT}`;

const LINUX = process.platform === 'linux';
if (process.platform !== 'darwin' && !LINUX) { console.error('DevMon runs on macOS and Linux.'); process.exit(1); }
const UNIT = path.join(os.homedir(), '.config', 'systemd', 'user', 'devmon.service');

// Linux: a systemd user service instead of the macOS LaunchAgent + menu-bar icon
function linuxInstall() {
  const app = persistentApp();
  fs.mkdirSync(path.join(STATE, 'logs'), { recursive: true });
  fs.mkdirSync(path.dirname(UNIT), { recursive: true });
  fs.writeFileSync(UNIT, require(path.join(app, 'lib', 'linux.js')).systemdUnit(process.execPath, path.join(app, 'server.js'), STATE));
  execFileSync('systemctl', ['--user', 'daemon-reload'], { stdio: 'inherit' });
  execFileSync('systemctl', ['--user', 'enable', '--now', 'devmon.service'], { stdio: 'inherit' });
  console.log(require(path.join(app, 'claude', 'install-hooks.js')).all(false, PORT).msg);
  console.log(`Done. DevMon starts at login: ${URL}  (menu-bar icon and browser tabs are macOS-only)`);
}
function linuxUninstall() {
  try { execFileSync('systemctl', ['--user', 'disable', '--now', 'devmon.service'], { stdio: 'inherit' }); } catch {}
  fs.rmSync(UNIT, { force: true });
  try { execFileSync('systemctl', ['--user', 'daemon-reload']); } catch {}
  console.log(require(path.join(APP, 'claude', 'install-hooks.js')).all(true).msg);
  console.log('DevMon will no longer start at login.');
}

const listening = () => new Promise((res) => {
  const s = net.connect(PORT, '127.0.0.1', () => { s.end(); res(true); });
  s.on('error', () => res(false));
});

// npx runs from a temporary cache that npm may delete, so anything that must last (login items, Claude hooks) uses a copy in ~/.devmon/app.
function persistentApp() {
  if (!APP.includes(`${path.sep}_npx${path.sep}`)) return APP;
  const dest = path.join(STATE, 'app');
  fs.rmSync(dest, { recursive: true, force: true });
  for (const f of ['server.js', 'index.html', 'install.sh', 'uninstall.sh', 'start.sh', 'package.json', 'bin', 'lib', 'claude', 'menubar'])
    if (fs.existsSync(path.join(APP, f))) fs.cpSync(path.join(APP, f), path.join(dest, f), { recursive: true });
  console.log(`Copied DevMon to ${dest}`);
  return dest;
}

// ---------- devmon status / devmon guard: the dashboard's data for terminals, scripts and any tool without hooks ----------
const api = async (p, body) => {
  const r = await fetch(`http://127.0.0.1:${PORT}${p}`, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-DevMon': '1' }, body: JSON.stringify(body) });
  const t = await r.text();
  return t ? JSON.parse(t) : null;
};
const size = (b) => b >= 2 ** 30 ? (b / 2 ** 30).toFixed(1) + ' GB' : Math.round(b / 2 ** 20) + ' MB';

async function status(json) {
  let s;
  try { s = await api('/api/stats'); } catch { console.error(`DevMon isn't running (${URL}). Start it with: devmon`); process.exit(1); }
  const th = s.thresholds, f = s.forecast || {}, m = s.mem;
  const lvl = m.freePct < th.criticalFreePct || (f.minutesLeft != null && f.minutesLeft < th.criticalMinutes) ? 'critical'
    : m.freePct < th.warnFreePct || (f.minutesLeft != null && f.minutesLeft < th.warnMinutes) ? 'tight' : 'ok';
  const servers = [...s.services.filter((v) => v.running), ...s.detected].map((v) => ({ name: v.name, port: (v.ports || [v.port]).filter(Boolean).join(','), memory: v.rss || 0 }));
  const sessions = [...s.claude.map((c) => ({ ...c, agent: 'Claude Code' })), ...(s.agents || [])].map((c) => ({ agent: c.agent, pid: c.pid, folder: c.cwd, memory: c.rss, idleMin: c.idleMin }));
  if (json) {
    console.log(JSON.stringify({ level: lvl, freePct: m.freePct, used: m.used, total: m.total, minutesLeft: f.minutesLeft ?? null, servers, sessions, groups: s.groups.slice(0, 8).map((g) => ({ name: g.name, memory: g.rss, count: g.count })) }, null, 2));
    return;
  }
  const col = process.stdout.isTTY ? (n, t) => `\x1b[${n}m${t}\x1b[0m` : (n, t) => t;
  const lc = lvl === 'ok' ? 32 : lvl === 'tight' ? 33 : 31;
  console.log(`${col(lc, '●')} Memory ${col(1, lvl)}: ${m.freePct}% free · ${size(m.used)} of ${size(m.total)} used${f.minutesLeft != null ? col(31, ` · runs out in ~${Math.round(f.minutesLeft)} min`) : ''}`);
  console.log(`  Top: ${s.groups.slice(0, 5).map((g) => `${g.name} ${size(g.rss)}`).join(' · ')}`);
  console.log(servers.length ? `  Servers: ${servers.map((v) => `${v.name}${v.port ? ' :' + v.port : ''} ${size(v.memory)}`).join(' · ')}` : '  Servers: none running');
  if (sessions.length) console.log(`  Agents: ${sessions.map((c) => `${c.agent} ${size(c.memory)}${c.idleMin >= 20 ? ` (idle ${c.idleMin} min)` : ''}`).join(' · ')}`);
  console.log(`  ${URL}`);
}

// devmon guard [--check] [--force] -- <command...>: exit 2 with the reason when memory is too low for it; otherwise run it
async function guard(args) {
  const i = args.indexOf('--');
  const opts = i < 0 ? args.filter((a) => a.startsWith('--')) : args.slice(0, i);
  const argv = i < 0 ? args.filter((a) => !a.startsWith('--')) : args.slice(i + 1);
  if (!argv.length) { console.error('Usage: devmon guard [--check] [--force] -- <command> [args...]'); process.exit(64); }
  const command = argv.join(' ');
  if (!opts.includes('--force')) {
    let d = null;
    try { d = await api('/api/claude/pretool?agent=cli', { tool_input: { command } }); } catch { /* DevMon not running: don't block */ }
    const reason = d && d.hookSpecificOutput && d.hookSpecificOutput.permissionDecision === 'deny' && d.hookSpecificOutput.permissionDecisionReason;
    if (reason) { console.error(reason); process.exit(2); }
  }
  if (opts.includes('--check')) process.exit(0);
  // one argument = a shell command line ("npm run build && npm test"); several = run as given
  const child = argv.length === 1 ? spawn(argv[0], { stdio: 'inherit', shell: true }) : spawn(argv[0], argv.slice(1), { stdio: 'inherit' });
  child.on('error', (e) => { console.error(e.message); process.exit(127); });
  child.on('exit', (code, sig) => process.exit(sig ? 128 + (os.constants.signals[sig] || 1) : code));
}

async function main() {
  const [cmd = 'start', ...args] = process.argv.slice(2);
  switch (cmd) {
    case 'start': {
      if (!(await listening())) {
        fs.mkdirSync(path.join(STATE, 'logs'), { recursive: true });
        const out = fs.openSync(path.join(STATE, 'logs', 'server.log'), 'a');
        spawn(process.execPath, [path.join(APP, 'server.js')], { detached: true, stdio: ['ignore', out, out] }).unref();
        for (let i = 0; i < 30 && !(await listening()); i++) await new Promise((r) => setTimeout(r, 200));
      }
      console.log(`DevMon → ${URL}`);
      spawn(LINUX ? 'xdg-open' : 'open', [URL], { stdio: 'ignore' }).on('error', () => {});
      break;
    }
    case 'run': require(path.join(APP, 'server.js')).start(); break;
    case 'install': if (LINUX) linuxInstall(); else execFileSync('/bin/sh', [path.join(persistentApp(), 'install.sh')], { stdio: 'inherit' }); break;
    case 'uninstall': if (LINUX) linuxUninstall(); else execFileSync('/bin/sh', [path.join(APP, 'uninstall.sh')], { stdio: 'inherit' }); break;
    case 'hooks': {
      const remove = args.includes('--remove'), agent = args.find((a) => !a.startsWith('-')) || 'claude';
      const ih = require(path.join(remove ? APP : persistentApp(), 'claude', 'install-hooks.js'));
      const r = agent === 'all' ? ih.all(remove) : ih(remove, undefined, agent);
      console.log(r.msg); process.exit(r.ok ? 0 : 1);
    }
    case 'status': return status(args.includes('--json'));
    case 'guard': return guard(args);
    case 'doctor': {
      const doc = require(path.join(APP, 'lib', 'doctor.js'));
      const list = await doc.checks({ stateDir: STATE, port: PORT, appDir: APP, hooksStatus: require(path.join(APP, 'claude', 'install-hooks.js')).status() });
      console.log(args.includes('--json') ? JSON.stringify(list, null, 2) : doc.print(list));
      process.exit(list.some((x) => x.level === 'fail') ? 1 : 0);
    }
    default:
      console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(1, 9).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
  }
}
main().catch((e) => { console.error(e.message); process.exit(1); });
