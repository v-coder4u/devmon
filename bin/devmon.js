#!/usr/bin/env node
// devmon            start DevMon in the background (if needed) and open the dashboard
// devmon run        run the server in this terminal
// devmon install    start at login + menu-bar icon (+ hooks for the coding agents you have)
// devmon uninstall  undo install
// devmon hooks [claude|codex|gemini|all]   connect a coding agent (default claude; add --remove to disconnect)
// devmon status [--json]            memory, dev servers and agent sessions in the terminal
// devmon guard [--check] -- <cmd>   run <cmd> only if memory allows (exit 2 if held back; --force skips the check)
// devmon doctor [--json]            check the setup and say what to fix
// devmon security status | scan (--file P | --folder P | --downloads | --apps | --quick | --full) [--json]
//                 | incidents [--all] [--json] | incident <id> reviewed|false-positive|ignored|resolved [reason]
//                 | quarantine list | quarantine add <incident-id> | quarantine restore <id>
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
// every call is signed with DevMon's key and its answer checked for DevMon's proof (lib/auth.js), so a program that took
// the port while DevMon was down can't answer for it
const call = require(path.join(APP, 'lib', 'auth.js')).client(STATE, PORT);
const api = async (p, body) => {
  const r = await call(p, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-DevMon': '1' }, body: JSON.stringify(body) });
  const t = await r.text();
  return t ? JSON.parse(t) : null;
};
const why = (e) => (e.code === 'no-key' ? `DevMon's key isn't in ${path.join(STATE, 'token')}: start DevMon (it makes one), or set DEVMON_HOME to the folder it runs with.`
  : e.code === 'not-devmon' ? `Something other than DevMon is answering on port ${PORT}. Find it with: lsof -nP -iTCP:${PORT} -sTCP:LISTEN`
  : e.code === 'locked' ? `DevMon refused this terminal's key (${path.join(STATE, 'token')}). Was it started with another DEVMON_HOME? Restart it.`
  : `DevMon isn't running (${URL}). Start it with: devmon`);
const size = (b) => b >= 2 ** 30 ? (b / 2 ** 30).toFixed(1) + ' GB' : Math.round(b / 2 ** 20) + ' MB';

async function status(json) {
  let s;
  try { s = await api('/api/stats'); } catch (e) { console.error(why(e)); process.exit(1); }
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
    try { d = await api('/api/claude/pretool?agent=cli', { tool_input: { command } }); } catch { /* DevMon not running, or not really DevMon: don't block */ }
    const reason = d && d.hookSpecificOutput && d.hookSpecificOutput.permissionDecision === 'deny' && d.hookSpecificOutput.permissionDecisionReason;
    if (reason) { console.error(reason); process.exit(2); }
  }
  if (opts.includes('--check')) process.exit(0);
  // one argument = a shell command line ("npm run build && npm test"); several = run as given
  const child = argv.length === 1 ? spawn(argv[0], { stdio: 'inherit', shell: true }) : spawn(argv[0], argv.slice(1), { stdio: 'inherit' });
  child.on('error', (e) => { console.error(e.message); process.exit(127); });
  child.on('exit', (code, sig) => process.exit(sig ? 128 + (os.constants.signals[sig] || 1) : code));
}

// ---------- devmon security: the file scanner, incidents and quarantine from a terminal ----------
// names come from scanned files and archives: control characters would let them drive the terminal (erase lines, set the clipboard)
const plain = (s) => String(s ?? '').replace(/[\x00-\x1f\x7f-\x9f]/g, '?');
const home = os.homedir(), short = (p) => plain(p && p.startsWith(home + '/') ? '~' + p.slice(home.length) : p);
const when = (t) => (t ? new Date(t).toLocaleString() : 'never');
const SEV_ORDER = ['critical', 'high', 'medium', 'low', 'info'];
async function security(args) {
  const [sub, ...rest] = args, json = rest.includes('--json');
  const usage = (msg) => { if (msg) console.error(msg); console.error('Usage: devmon security status | scan (--file PATH | --folder PATH | --downloads | --apps | --quick | --full) [--json] | incidents [--all] [--json] | incident ID ACTION [reason] | quarantine list | quarantine add INCIDENT | quarantine restore ID'); process.exit(2); };
  let ping; try { ping = await api('/api/security/scan-files'); } catch (e) { console.error(why(e)); process.exit(2); }
  if (sub === 'scan') {
    const flags = { '--file': 'file', '--folder': 'folder', '--downloads': 'downloads', '--apps': 'apps', '--quick': 'quick', '--full': 'full' };
    const flag = rest.find((a) => flags[a]); if (!flag) usage('Say what to scan.');
    const kind = flags[flag], p = ['file', 'folder'].includes(kind) ? rest[rest.indexOf(flag) + 1] : undefined;
    if (['file', 'folder'].includes(kind) && (!p || p.startsWith('--'))) usage(`${flag} needs a path.`);
    const r = await api('/api/security/scan-files', { kind, path: p ? path.resolve(p) : undefined });
    if (!r.ok) { console.error(plain(r.msg)); process.exit(2); }
    let v;
    for (;;) {
      await new Promise((res) => setTimeout(res, 400));
      v = (await api('/api/security/scan-files')).job;
      if (v && v.id === r.job && v.status !== 'running') break;
      if (!json && process.stderr.isTTY && v) process.stderr.write(`\r\x1b[KScanned ${v.scanned} of ${v.files} files${v.current ? `: ${v.current.slice(-60)}` : ''}`);
    }
    if (!json && process.stderr.isTTY) process.stderr.write('\r\x1b[K');
    if (json) console.log(JSON.stringify(v, null, 2));
    else {
      const found = [...v.found].sort((a, b) => SEV_ORDER.indexOf(a.severity) - SEV_ORDER.indexOf(b.severity));
      for (const f of found) {
        console.log(`${f.severity.toUpperCase().padEnd(8)} ${short(f.path)}${f.member ? ` ▸ ${plain(f.member)}` : ''}  ${plain(f.rule)}`);
        console.log(`         ${plain(f.title)}`);
        for (const e of f.evidence.slice(0, 3)) console.log(`         · ${plain(e)}`);
        if (f.incident) console.log(`         incident ${f.incident}: devmon security quarantine add ${f.incident}`);
      }
      const secs = ((v.endedAt - v.startedAt) / 1000).toFixed(1);
      console.log(`${found.length ? `Found ${found.length} thing${found.length > 1 ? 's' : ''} to look at.` : 'Nothing found.'} Scanned ${v.scanned} file${v.scanned === 1 ? '' : 's'} (${v.skipped} skipped, ${v.cached} unchanged since the last scan) in ${secs} s${v.status === 'cancelled' ? '; the scan was cancelled' : ''}.`);
      if (v.errorCount) console.log(`${v.errorCount} couldn't be read, e.g. ${short(v.errors[0].path)}: ${plain(v.errors[0].error)}`);
      if (v.notChecked) console.log(`Not checked: ${v.notChecked}.`);
    }
    process.exit(v.found.length ? 1 : 0);
  }
  if (sub === 'incidents') {
    const v = await api('/api/security/incidents'), items = rest.includes('--all') ? v.items : v.items.filter((i) => i.status === 'open');
    if (json) { console.log(JSON.stringify({ ...v, items }, null, 2)); return; }
    if (!items.length) console.log(rest.includes('--all') ? 'No incidents yet.' : 'No open incidents. (--all shows reviewed and closed ones too.)');
    for (const i of items) console.log(`${i.id}  ${when(i.at)}  ${i.severity.padEnd(8)} ${i.status.padEnd(14)} ${plain(i.rule || i.category)}  ${short(i.path) || ''}`);
    if (!v.chain.ok) console.log(`Warning: the incident log was changed outside DevMon (line ${v.chain.brokenAt}).`);
    return;
  }
  if (sub === 'incident') {
    const [id, action, ...why] = rest.filter((a) => a !== '--json'); if (!id || !action) usage();
    const r = await api('/api/security/incident', { id, action, reason: why.join(' ') }); console.log(plain(r.msg)); process.exit(r.ok ? 0 : 1);
  }
  if (sub === 'quarantine') {
    const [what, id] = rest;
    if (what === 'list' || !what) {
      const q = (await api('/api/security')).quarantine;
      if (json) { console.log(JSON.stringify(q, null, 2)); return; }
      if (!q.length) console.log('Quarantine is empty.');
      for (const r of q) console.log(`${r.qid}  ${when(r.at)}  ${short(r.from)}${r.rule ? `  (${plain(r.rule)})` : ''}`);
      return;
    }
    if (what === 'add' && id) { const r = await api('/api/security/quarantine-file', { id }); console.log(plain(r.msg)); process.exit(r.ok ? 0 : 1); }
    if (what === 'restore' && id) { const r = await api('/api/security/restore', { qid: id }); console.log(plain(r.msg)); process.exit(r.ok ? 0 : 1); }
    usage();
  }
  if (sub === 'status' || !sub) {
    const [inc, sec, cfg] = await Promise.all([api('/api/security/incidents'), api('/api/security'), api('/api/config')]);
    const j = ping.job, e = ping.engine;
    const rows = [
      ['On-demand file scanning', `active (rules ${e.version}: ${e.rules} rules, ${e.hashes} known-bad hash${e.hashes === 1 ? '' : 'es'})`],
      ['Real-time file protection', 'not available (needs the optional helper planned for a later release)'],
      ['Coding-agent guard', cfg.guardSecurity === false ? 'off' : 'on'],
      ['Rule updates', 'off: bundled rules only, no internet'],
      ['Last file scan', j ? `${j.kind}, ${when(j.endedAt || j.startedAt)}, ${j.status}, ${j.found.length} found` : 'never'],
      ['Open incidents', `${inc.open} (of ${inc.total})`],
      ['Incident log', inc.chain.ok ? 'intact' : `changed outside DevMon at line ${inc.chain.brokenAt}`],
      ['Quarantine', `${sec.quarantine.length} item${sec.quarantine.length === 1 ? '' : 's'}`],
    ];
    if (json) console.log(JSON.stringify(Object.fromEntries(rows), null, 2));
    else for (const [k, v] of rows) console.log(`${k.padEnd(27)} ${v}`);
    return;
  }
  usage();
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
      // A one-time code signs this browser in. It goes into a private page that forwards to the dashboard, and only that
      // file's name is passed to the browser: a code on the command line could be read and used first by another account.
      let target = URL, page = null;
      try {
        const c = await api('/api/login-code', {});
        if (c && /^[0-9a-f]{32}$/.test(c.code)) {
          page = path.join(STATE, `open-${process.pid}-${Date.now()}.html`);
          const to = `${URL}/#login=${c.code}`;
          fs.writeFileSync(page, `<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=${to}"><title>DevMon</title><script>location.replace(${JSON.stringify(to)})</script>`, { mode: 0o600, flag: 'wx' });
          target = page;
        }
      } catch (e) { if (e.code === 'not-devmon') { console.error(why(e)); process.exit(1); } }
      console.log(`DevMon → ${URL}`);
      const opener = spawn(process.env.DEVMON_OPENER || (LINUX ? 'xdg-open' : 'open'), [target], { stdio: 'ignore' });
      opener.on('error', () => {});
      if (page) { await new Promise((r) => { opener.on('exit', r); opener.on('error', r); }); await new Promise((r) => setTimeout(r, 3000)); try { fs.unlinkSync(page); } catch {} } // the browser has read it by now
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
    case 'security': return security(args);
    case 'doctor': {
      const doc = require(path.join(APP, 'lib', 'doctor.js'));
      const list = await doc.checks({ stateDir: STATE, port: PORT, appDir: APP, hooksStatus: require(path.join(APP, 'claude', 'install-hooks.js')).status() });
      console.log(args.includes('--json') ? JSON.stringify(list, null, 2) : doc.print(list));
      process.exit(list.some((x) => x.level === 'fail') ? 1 : 0);
    }
    default:
      console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(1, 12).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
  }
}
main().catch((e) => { console.error(e.message); process.exit(1); });
