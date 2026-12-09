#!/usr/bin/env node
// DevMon — local memory/CPU monitor + dev-server manager for macOS. Zero dependencies.
// Run:  node server.js   → http://localhost:7777
const http = require('http');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { execFile, spawn } = require('child_process');

const PORT = +process.env.PORT || 7777;
const ME = os.userInfo().username;
const HOME = os.homedir();
// Where settings, logs and history live: DEVMON_HOME, else next to server.js if a config.json is already there (older installs), else ~/.devmon
const STATE_DIR = process.env.DEVMON_HOME || (fs.existsSync(path.join(__dirname, 'config.json')) ? __dirname : path.join(HOME, '.devmon'));
fs.mkdirSync(STATE_DIR, { recursive: true });
const CONFIG_FILE = path.join(STATE_DIR, 'config.json');
const LOG_DIR = path.join(STATE_DIR, 'logs');
fs.mkdirSync(LOG_DIR, { recursive: true });
// Optional folder holding your projects: only used to look for .next caches. Without it, DevMon scans the folders of your dev servers.
const ROOT = process.env.DEVMON_ROOT || (() => { try { return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')).root; } catch { return null; } })() || null;
const GB = 2 ** 30, MB = 2 ** 20;

// ---------- config ----------
const DEFAULT_CONFIG = {
  autoCleanup: false,          // when memory is critical: stop orphaned Playwright browsers + test workers
  autoRestart: false,          // restart a dev server that is well over its limit AND still growing
  guardClaude: true,           // Claude Code hook: refuse heavy commands (builds/tests) when memory is low
  notify: true,
  // Servers DevMon can start for you. Running dev servers are also found automatically; "Save" one in the page to add it here.
  // { id, name, cwd (absolute, ~/..., or relative to "root"), port, capMb, kind: 'node'|'java'|'other', cmd ({cap} = capMb), env }
  services: [],
  profiles: [{ id: 'none', name: 'Stop all', services: [] }],
  // Postgres panel: psql is found automatically; set user/db/password only if the defaults don't connect. false = hide.
  postgres: {},
};
function loadConfig() {
  try {
    const c = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    return { ...DEFAULT_CONFIG, ...c, postgres: c.postgres === false ? false : { ...(c.postgres || {}) } };
  } catch { fs.writeFileSync(CONFIG_FILE, JSON.stringify(DEFAULT_CONFIG, null, 2)); return structuredClone(DEFAULT_CONFIG); }
}
let config = loadConfig();
const saveConfig = () => fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2));

function run(cmd, args, timeout = 8000, env) {
  return new Promise((res) =>
    execFile(cmd, args, { timeout, maxBuffer: 64 << 20, env: env ? { ...process.env, ...env } : process.env }, (e, out, err) =>
      res({ ok: !e, out: String(out || ''), err: String(err || (e && e.message) || '') })));
}
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

// ---------- memory / cpu / disk ----------
async function memory() {
  const [vm, sw, mp] = await Promise.all([run('vm_stat', []), run('sysctl', ['vm.swapusage']), run('memory_pressure', ['-Q'])]);
  const ps = +(vm.out.match(/page size of (\d+)/) || [0, 16384])[1];
  const p = {};
  for (const l of vm.out.split('\n')) { const m = l.match(/^"?(.+?)"?:\s+(\d+)\./); if (m) p[m[1]] = +m[2] * ps; }
  const total = os.totalmem();
  const app = Math.max(0, (p['Anonymous pages'] || 0) - (p['Pages purgeable'] || 0));
  const wired = p['Pages wired down'] || 0;
  const compressed = p['Pages occupied by compressor'] || 0;
  const cached = (p['File-backed pages'] || 0) + (p['Pages purgeable'] || 0);
  const n = (k) => { const m = sw.out.match(new RegExp(k + ' = ([\\d.]+)M')); return m ? +m[1] * MB : 0; };
  return {
    total, used: app + wired + compressed, app, wired, compressed, cached,
    compressedStored: p['Pages stored in compressor'] || 0,
    swapTotal: n('total'), swapUsed: n('used'),
    freePct: process.env.DEVMON_SIMULATE_FREE ? +process.env.DEVMON_SIMULATE_FREE : +((mp.out.match(/free percentage:\s*(\d+)%/) || [0, -1])[1]), // simulate only for testing
  };
}
let lastCpu = os.cpus();
function cpu() {
  const now = os.cpus();
  const cores = now.map((c, i) => {
    const a = lastCpu[i].times, b = c.times, idle = b.idle - a.idle;
    const tot = Object.keys(b).reduce((s, k) => s + (b[k] - a[k]), 0);
    return tot ? Math.round(100 * (1 - idle / tot)) : 0;
  });
  lastCpu = now;
  return { cores, avg: Math.round(cores.reduce((a, b) => a + b, 0) / cores.length), load: os.loadavg() };
}
async function disk() {
  const r = await run('df', ['-k', '/System/Volumes/Data']);
  const f = (r.out.trim().split('\n')[1] || '').split(/\s+/);
  return { total: +f[1] * 1024, used: +f[2] * 1024, avail: +f[3] * 1024 };
}

// ---------- processes ----------
function classify(cmd) {
  const c = cmd.toLowerCase();
  {
    const exe0 = path.basename(cmd.split(/\s+/)[0] || '');
    if (/^-?(zsh|bash|sh|fish|login|tmux)$/.test(exe0)) return 'Shells';
  }
  if (/ms-playwright|playwright.*chrom|chrom.*--remote-debugging-pipe/.test(c)) return 'Playwright browsers';
  const exe = path.basename(cmd.split(/\s+/)[0] || '');
  if (/^-?(zsh|bash|sh|fish|login|tmux)$/.test(exe)) return 'Shells';
  if (exe === 'claude' || /^\S*node\S*\s+\S*@anthropic-ai\/claude-code/.test(cmd)) return 'Claude Code';
  if (/mcp/.test(c) && /node|npm|npx|python|uv/.test(c)) return 'MCP servers';
  if (/surefire|jest-worker|vitest|\/jest\b|playwright test|tinypool/.test(c)) return 'Test workers';
  if (/\bjava\b|\/java |jdk|openjdk/.test(c)) return 'Java / Spring';
  if (/next-server|next dev|next\/dist|turbopack/.test(c)) return 'Next.js';
  if (/google chrome|chromium/.test(c)) return 'Chrome';
  if (/(^|\/)node(\s|$)|npm|npx|tsserver|esbuild/.test(c)) return 'Node (other)';
  if (/postgres/.test(c)) return 'Postgres';
  if (/redis-server/.test(c)) return 'Redis';
  if (/visual studio code|code helper|cursor|intellij|idea/.test(c)) return 'Editors / IDE';
  if (/docker|qemu|colima|com\.apple\.virtualization/.test(c)) return 'Docker / VMs';
  return 'macOS + other apps';
}
async function psList() {
  const r = await run('ps', ['-axww', '-o', 'pid=,ppid=,pgid=,rss=,%cpu=,etime=,user=,command=']);
  const list = [];
  for (const l of r.out.split('\n')) {
    const m = l.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+([\d.]+)\s+(\S+)\s+(\S+)\s+(.*)$/);
    if (!m) continue;
    const command = m[8];
    const app = command.match(/\/Contents\/MacOS\/(.+?)(?= -|$)/);
    let name = app ? app[1] : path.basename(command.split(/\s+/)[0] || '');
    if (/Google Chrome Helper/.test(command)) name = 'Chrome Helper' + (/Renderer/.test(command) ? ' (tab)' : '');
    if (name.length > 40) name = name.slice(0, 40) + '…';
    list.push({ pid: +m[1], ppid: +m[2], pgid: +m[3], rss: +m[4] * 1024, cpu: +m[5], etime: m[6], user: m[7], command, name, group: classify(command), mine: m[7] === ME });
  }
  return list;
}
let portCache = { t: 0, map: {} };
async function ports(force) {
  if (!force && Date.now() - portCache.t < 10000) return portCache.map;
  const r = await run('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-Fpn']);
  const map = {}; let pid;
  for (const l of r.out.split('\n')) {
    if (l[0] === 'p') pid = +l.slice(1);
    else if (l[0] === 'n' && pid) (map[pid] ||= new Set()).add(l.split(':').pop());
  }
  for (const k in map) map[k] = [...map[k]];
  portCache = { t: Date.now(), map };
  return map;
}
const cwdMap = {};
async function cwds(pids) {
  const need = pids.filter((p) => !(p in cwdMap));
  if (!need.length) return;
  const r = await run('lsof', ['-a', '-p', need.join(','), '-d', 'cwd', '-Fn']);
  let pid;
  for (const l of r.out.split('\n')) {
    if (l[0] === 'p') pid = +l.slice(1);
    else if (l[0] === 'n' && pid) cwdMap[pid] = l.slice(1);
  }
  for (const p of need) cwdMap[p] ??= '';
}

const svcDir = (s) => path.resolve(ROOT || HOME, String(s.cwd || '').replace(/^~(?=\/|$)/, HOME));

// ---------- auto-detect dev servers that DevMon doesn't manage ----------
const MARKERS = ['package.json', 'pom.xml', 'build.gradle', 'build.gradle.kts', 'pyproject.toml', 'requirements.txt', 'manage.py', 'Gemfile', 'go.mod', 'Cargo.toml', 'composer.json', 'mix.exs', 'deno.json'];
const NOT_DEV = new Set(['Claude Code', 'MCP servers', 'Chrome', 'Editors / IDE', 'Docker / VMs', 'Postgres', 'Redis', 'Shells', 'Playwright browsers', 'Test workers']);
const projCache = new Map();
function projectRoot(dir) {
  if (!dir || dir === '/' || !dir.startsWith(HOME + '/') || dir.startsWith(path.join(HOME, 'Library') + '/')) return null;
  if (projCache.has(dir)) return projCache.get(dir);
  let d = dir, found = null;
  for (let i = 0; i < 5 && d.length > HOME.length; i++, d = path.dirname(d)) if (MARKERS.some((m) => fs.existsSync(path.join(d, m)))) { found = d; break; }
  projCache.set(dir, found);
  return found;
}
const interactiveShell = (cmd) => /^-?\S*\b(zsh|bash|sh|fish|login|tmux)\s*(-l|-i|--login)?\s*$/.test(cmd.trim());
function kindOf(group) { return group === 'Java / Spring' ? 'java' : /Next|Node/.test(group) ? 'node' : 'other'; }
async function detectServers(list, pm, known) {
  const byPid = new Map(list.map((p) => [p.pid, p]));
  const cand = Object.entries(pm).map(([pid, ports]) => [byPid.get(+pid), ports.map(Number).filter((n) => n >= 1024)])
    .filter(([p, ports]) => p && p.mine && ports.length && p.pid !== process.pid && !known.has(p.pid) && !NOT_DEV.has(p.group));
  if (!cand.length) return [];
  await cwds(cand.map(([p]) => p.pid));
  const roots = new Map(); // launcher pid -> { ports, project, listener }
  for (const [p, ports] of cand) {
    const project = projectRoot(cwdMap[p.pid]);
    if (!project) continue;
    // climb to the command that launched it (npm run dev, ./mvnw ..., python manage.py ...), stopping at a terminal shell or Claude
    let root = p;
    for (let i = 0; i < 8; i++) {
      const up = byPid.get(root.ppid);
      if (!up || up.pid <= 1 || !up.mine || up.group === 'Claude Code' || /\/Contents\/MacOS\//.test(up.command) || interactiveShell(up.command)) break;
      root = up;
    }
    const r = roots.get(root.pid) || { root, ports: [], project, listener: p };
    r.ports.push(...ports); roots.set(root.pid, r);
  }
  await cwds([...roots.keys()]);
  return [...roots.values()].map(({ root, ports, project, listener }) => {
    const tree = treeOf([root.pid], list);
    let growth = null;
    for (const t of tree) { const h = PROC_HIST.get(t.pid); const g = h && slopeMbPerMin(h.samples); if (g != null) growth = (growth || 0) + g; }
    const port = Math.min(...ports);
    const fw = listener.group === 'Next.js' ? 'Next.js' : listener.group === 'Java / Spring' ? 'Java' : /node|npm|npx|vite|bun|deno/.test(listener.command) ? 'Node' : /python|uvicorn|gunicorn|flask|django/i.test(listener.command) ? 'Python' : /ruby|rails|puma/.test(listener.command) ? 'Ruby' : listener.name;
    return {
      id: 'auto-' + root.pid, name: `${path.basename(project)} (${fw})`, label: path.basename(project), port, ports: [...new Set(ports)].sort((a, b) => a - b),
      cwd: cwdMap[root.pid] || project, project, cmd: root.command, kind: kindOf(listener.group), detected: true,
      exists: true, running: true, starting: false, managed: false, capMb: null,
      rss: tree.reduce((a, t) => a + t.rss, 0), cpu: tree.reduce((a, t) => a + t.cpu, 0), pids: tree.map((t) => t.pid), growth,
    };
  });
}
async function adoptService(id) {
  const d = (snap?.detected || []).find((x) => x.id === id);
  if (!d) return { ok: false, msg: 'That server is no longer running' };
  let sid = d.label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'server';
  for (let i = 2; config.services.some((x) => x.id === sid); i++) sid = sid.replace(/-\d+$/, '') + '-' + i;
  const cmd = d.cmd.replace(/^\/bin\/(ba|z)?sh\s+(?=\.\/)/, '').trim();
  config.services.push({ id: sid, name: d.name, cwd: d.cwd.replace(HOME, '~'), port: d.port, capMb: d.kind === 'java' ? 1024 : 2048, kind: d.kind, cmd });
  saveConfig();
  return { ok: true, msg: `Saved ${d.name}. DevMon can now start and stop it; check its command in config.json: ${cmd.slice(0, 120)}` };
}

// ---------- history + growth ----------
const SYS_HIST = [];               // 1 hour at 5 s
const PROC_HIST = new Map();       // pid -> { name, group, samples: [[t, rss]] } (10 min)
const LAST_ACTIVE = new Map();     // pid -> last time cpu > 2%
function slopeMbPerMin(samples, windowMs = 10 * 60000) {
  const now = Date.now();
  const s = samples.filter(([t]) => now - t <= windowMs);
  if (s.length < 6 || s[s.length - 1][0] - s[0][0] < 2 * 60000) return null;
  const n = s.length, mx = s.reduce((a, [t]) => a + t, 0) / n, my = s.reduce((a, [, v]) => a + v, 0) / n;
  let num = 0, den = 0;
  for (const [t, v] of s) { num += (t - mx) * (v - my); den += (t - mx) ** 2; }
  return den ? (num / den) * 60000 / MB : null;
}

// ---------- services ----------
const spawned = {}; // id -> pid of the process group we started
function treeOf(rootPids, list) {
  const kids = {}; for (const p of list) (kids[p.ppid] ||= []).push(p);
  const byPid = new Map(list.map((p) => [p.pid, p]));
  const out = new Map(), stack = [...rootPids];
  while (stack.length) {
    const pid = stack.pop(); if (out.has(pid)) continue;
    const p = byPid.get(pid); if (p) out.set(pid, p);
    for (const k of kids[pid] || []) stack.push(k.pid);
  }
  return [...out.values()];
}
function serviceStatus(list, pm) {
  return config.services.map((s) => {
    const listeners = Object.entries(pm).filter(([, ports]) => ports.includes(String(s.port))).map(([pid]) => +pid);
    const roots = [...listeners];
    if (spawned[s.id] && alive(spawned[s.id])) roots.push(spawned[s.id]);
    const tree = treeOf(roots, list);
    const pids = tree.map((p) => p.pid);
    let growth = null;
    for (const pid of pids) { const h = PROC_HIST.get(pid); const g = h && slopeMbPerMin(h.samples); if (g != null) growth = (growth || 0) + g; }
    return {
      id: s.id, name: s.name, label: s.id, port: s.port, capMb: s.capMb, cwd: s.cwd,
      exists: fs.existsSync(svcDir(s)),
      running: listeners.length > 0, starting: !listeners.length && tree.length > 0,
      managed: !!(spawned[s.id] && alive(spawned[s.id])),
      rss: tree.reduce((a, p) => a + p.rss, 0), cpu: tree.reduce((a, p) => a + p.cpu, 0), pids, growth,
    };
  });
}
async function startService(id) {
  const s = config.services.find((x) => x.id === id);
  if (!s) return { ok: false, msg: 'Unknown service' };
  const pm = await ports(true);
  if (Object.values(pm).some((p) => p.includes(String(s.port)))) return { ok: false, msg: `${s.name} is already running on :${s.port}` };
  const cwd = svcDir(s);
  if (!fs.existsSync(cwd)) return { ok: false, msg: 'Folder not found: ' + cwd };
  const fd = fs.openSync(path.join(LOG_DIR, s.id + '.log'), 'w');
  const env = { ...process.env, ...(s.env || {}) };
  if (s.kind === 'node') env.NODE_OPTIONS = `--max-old-space-size=${s.capMb}`;
  const cmd = s.cmd.replaceAll('{cap}', s.capMb);
  const child = spawn('/bin/zsh', ['-lc', cmd], { cwd, env, detached: true, stdio: ['ignore', fd, fd] });
  child.unref(); fs.closeSync(fd);
  spawned[s.id] = child.pid;
  return { ok: true, msg: `Starting ${s.name} with a ${s.capMb} MB limit. Log: ${short(path.join(LOG_DIR, s.id + '.log'))}` };
}
const recentStops = {}; const recentKills = new Map();
async function stopService(id) {
  const d = (snap?.detected || []).find((x) => x.id === id);
  if (d) {
    const mine = new Set((await psList()).filter((p) => p.mine).map((p) => p.pid));
    const pids = d.pids.filter((pid) => mine.has(pid) && !PROTECTED.has(pid));
    for (const pid of pids) { recentKills.set(pid, Date.now()); try { process.kill(pid, 'SIGTERM'); } catch {} }
    setTimeout(() => { for (const pid of pids) { try { if (alive(pid)) process.kill(pid, 'SIGKILL'); } catch {} } }, 8000);
    portCache.t = 0;
    return { ok: true, msg: `Stopping ${d.name}` };
  }
  const s = config.services.find((x) => x.id === id);
  if (!s) return { ok: false, msg: 'Unknown service' };
  const list = await psList(), pm = await ports(true);
  const st = serviceStatus(list, pm).find((x) => x.id === id);
  const groups = new Set();
  if (spawned[id] && alive(spawned[id])) groups.add(spawned[id]);
  const byPid = new Map(list.map((p) => [p.pid, p]));
  const pids = st.pids.filter((pid) => byPid.get(pid)?.mine);
  if (!pids.length && !groups.size) return { ok: false, msg: `${s.name} isn't running` };
  for (const g of groups) { try { process.kill(-g, 'SIGTERM'); } catch {} }
  for (const pid of pids) { try { process.kill(pid, 'SIGTERM'); } catch {} }
  setTimeout(() => {
    for (const g of groups) { try { process.kill(-g, 'SIGKILL'); } catch {} }
    for (const pid of pids) { try { if (alive(pid)) process.kill(pid, 'SIGKILL'); } catch {} }
  }, 8000);
  delete spawned[id];
  recentStops[id] = Date.now();
  portCache.t = 0;
  return { ok: true, msg: `Stopping ${s.name}` };
}
async function restartService(id) {
  const r = await stopService(id);
  if (!r.ok) return startService(id);
  const s = config.services.find((x) => x.id === id);
  for (let i = 0; i < 20; i++) {
    await new Promise((res) => setTimeout(res, 1000));
    const pm = await ports(true);
    if (!Object.values(pm).some((p) => p.includes(String(s.port)))) return startService(id);
  }
  return { ok: false, msg: `Port ${s.port} is still busy; try again` };
}

// ---------- sampler (runs even with no page open) ----------
let snap = null, prevSnap = null;
async function sample() {
  const [mem, list, pm, dk] = await Promise.all([memory(), psList(), ports(), disk()]);
  const c = cpu();
  const now = Date.now();
  const avail = mem.total - mem.used;
  SYS_HIST.push({ t: now, mem: Math.round(100 * mem.used / mem.total), cpu: c.avg, press: mem.freePct >= 0 ? 100 - mem.freePct : null, avail });
  while (SYS_HIST.length > 720) SYS_HIST.shift();

  // per-process history (top 80 + all of mine over 100 MB)
  const byRss = [...list].sort((a, b) => b.rss - a.rss);
  const track = new Set(byRss.slice(0, 80).map((p) => p.pid));
  for (const p of list) if (p.mine && p.rss > 100 * MB) track.add(p.pid);
  const livePids = new Set(list.map((p) => p.pid));
  for (const pid of PROC_HIST.keys()) if (!livePids.has(pid)) PROC_HIST.delete(pid);
  for (const pid of LAST_ACTIVE.keys()) if (!livePids.has(pid)) LAST_ACTIVE.delete(pid);
  for (const p of list) {
    if (p.cpu > 2 || !LAST_ACTIVE.has(p.pid)) LAST_ACTIVE.set(p.pid, now);
    if (!track.has(p.pid)) continue;
    const h = PROC_HIST.get(p.pid) || { samples: [] };
    h.name = p.name; h.group = p.group; h.samples.push([now, p.rss]);
    while (h.samples.length && now - h.samples[0][0] > 10 * 60000) h.samples.shift();
    PROC_HIST.set(p.pid, h);
  }

  await cwds(list.filter((p) => p.group === 'Claude Code' && p.mine).map((p) => p.pid));

  const decorate = (p) => {
    const h = PROC_HIST.get(p.pid);
    const xmx = p.command.match(/-Xmx(\S+)/), heap = p.command.match(/max-old-space-size=(\d+)/);
    return {
      pid: p.pid, ppid: p.ppid, name: p.name, group: p.group, rss: p.rss, cpu: p.cpu, etime: p.etime, mine: p.mine,
      command: p.command.slice(0, 400), ports: pm[p.pid], cwd: cwdMap[p.pid] || undefined,
      xmx: xmx && xmx[1], heapMb: heap && +heap[1],
      growth: h ? slopeMbPerMin(h.samples) : null,
      idleMin: Math.round((now - (LAST_ACTIVE.get(p.pid) ?? now)) / 60000),
    };
  };
  const groups = {};
  for (const p of list) { const g = (groups[p.group] ||= { name: p.group, rss: 0, cpu: 0, count: 0 }); g.rss += p.rss; g.cpu += p.cpu; g.count++; }

  // whole-machine forecast: how fast is available memory shrinking?
  const availSlope = slopeMbPerMin(SYS_HIST.map((h) => [h.t, h.avail]), 5 * 60000);
  const floor = 0.05 * mem.total;
  const minutesLeft = availSlope != null && availSlope < -5 ? Math.max(0, (avail - floor) / MB / -availSlope) : null;

  const mine = byRss.filter((p) => p.mine).map(decorate);
  const services = serviceStatus(list, pm);
  const live = new Set(list.map((p) => p.pid));
  for (const k in cwdMap) if (!live.has(+k)) delete cwdMap[k];
  snap = {
    t: now, host: os.hostname(), mem, cpu: c, disk: dk,
    forecast: { availSlopeMbMin: availSlope, minutesLeft },
    top: byRss.slice(0, 60).map(decorate),
    claude: mine.filter((p) => p.group === 'Claude Code'),
    leaks: mine.filter((p) => p.growth != null && p.growth > 15 && p.rss > 250 * MB).sort((a, b) => b.growth - a.growth).slice(0, 8),
    orphans: mine.filter((p) => p.ppid === 1 && ['Playwright browsers', 'Test workers'].includes(p.group)),
    groups: Object.values(groups).sort((a, b) => b.rss - a.rss),
    services, detected: await detectServers(list, pm, new Set(services.flatMap((x) => x.pids))),
    autoCleanup: config.autoCleanup, notifyOn: config.notify, autoRestart: config.autoRestart, guardClaude: config.guardClaude,
    profiles: config.profiles, profileJob,
    hist: SYS_HIST.slice(-120),
    events: EVENTS.slice(-30).reverse(),
    claudeHooks: claudeHooksInstalled(), hookCalls: HOOK_CALLS, blocked: BLOCKED.slice(-10).reverse(),
  };
  const prev = prevSnap; prevSnap = snap;
  persistHistory(snap);
  if (prev) detectExits(prev, snap);
  await autoRestartCheck(snap);
  await guard(snap);
}

// ---------- guard: notifications + optional auto-cleanup ----------
let lastNotify = 0, lastAuto = 0;
const short = (p) => (p || '').replace(/^\/Users\/[^/]+/, '~');
async function guard(s) {
  const m = s.mem;
  const critical = m.freePct >= 0 && m.freePct < 12;
  const soon = s.forecast.minutesLeft != null && s.forecast.minutesLeft < 10;
  const bigClaude = [...s.claude].sort((a, b) => b.rss - a.rss)[0];
  if ((critical || soon) && config.autoCleanup && Date.now() - lastAuto > 2 * 60000) {
    lastAuto = Date.now();
    const r = await freeMemory(true);
    if (r.count) notify(`Auto-cleanup stopped ${r.count} leftover process(es).`);
  }
  if (!config.notify || Date.now() - lastNotify < 5 * 60000) return;
  let msg = null;
  if (critical || soon) {
    msg = critical ? `Memory critical: ${m.freePct}% free.` : `Memory runs out in about ${Math.round(s.forecast.minutesLeft)} min.`;
    if (bigClaude && bigClaude.rss > 700 * MB) msg += ` Run /compact in the Claude session in ${short(bigClaude.cwd)} (${(bigClaude.rss / GB).toFixed(1)} GB).`;
    else if (s.leaks[0]) msg += ` ${s.leaks[0].name} is growing ${Math.round(s.leaks[0].growth)} MB/min.`;
  } else if (bigClaude && bigClaude.rss > 1.5 * GB) {
    msg = `Claude session in ${short(bigClaude.cwd)} is using ${(bigClaude.rss / GB).toFixed(1)} GB. Run /compact, or restart with claude --continue.`;
  }
  if (msg) { lastNotify = Date.now(); notify(msg); }
}
function notify(msg) { run('osascript', ['-e', `display notification ${JSON.stringify(msg)} with title "DevMon" sound name "Funk"`]); }

// ---------- actions ----------
const PROTECTED = new Set([0, 1, process.pid]);
async function kill(pid, force) {
  pid = +pid;
  if (!pid || PROTECTED.has(pid)) return { ok: false, msg: 'That process is protected.' };
  recentKills.set(pid, Date.now());
  try { process.kill(pid, force ? 'SIGKILL' : 'SIGTERM'); return { ok: true, msg: `Sent ${force ? 'SIGKILL' : 'SIGTERM'} to ${pid}` }; }
  catch (e) { return { ok: false, msg: e.code === 'EPERM' ? 'Not your process (needs sudo).' : e.message }; }
}
async function killGroup(group) {
  const allowed = ['Playwright browsers', 'Test workers'];
  if (!allowed.includes(group)) return { ok: false, msg: 'Group stop only allowed for: ' + allowed.join(', ') };
  const list = await psList(); let n = 0;
  for (const p of list) if (p.mine && p.group === group && p.pid !== process.pid) { try { process.kill(p.pid, 'SIGTERM'); n++; } catch {} }
  return { ok: true, msg: `Stopped ${n} ${group.toLowerCase()} process(es).` };
}
// Safe cleanup: only orphaned (parent died) Playwright browsers + test workers, then try purge.
async function freeMemory(silent) {
  const list = await psList(); let count = 0;
  for (const p of list) {
    if (p.mine && p.ppid === 1 && ['Playwright browsers', 'Test workers'].includes(p.group)) { try { process.kill(p.pid, 'SIGTERM'); count++; } catch {} }
  }
  const pg = await run('sudo', ['-n', '/usr/sbin/purge'], 60000);
  const msg = `Stopped ${count} leftover process(es).` + (pg.ok ? ' Purged cached memory.' : '');
  return { ok: true, count, msg: silent || count ? msg : msg + ' Nothing leftover. To free more, stop a dev server or an old Claude session.' };
}
async function purge() {
  const r = await run('sudo', ['-n', '/usr/sbin/purge'], 60000);
  return r.ok ? { ok: true, msg: 'Purged cached memory.' } : { ok: false, msg: 'purge needs your password. Run in a terminal:  sudo purge' };
}

// ---------- caches ----------
let cacheCache = { t: 0, list: [] };
async function caches(force) {
  if (!force && Date.now() - cacheCache.t < 60000) return cacheCache.list;
  const found = [];
  const walk = (dir, depth) => {
    if (depth > 3) return;
    let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (!e.isDirectory() || e.name === 'node_modules' || e.name === '.git') continue;
      const full = path.join(dir, e.name);
      if (e.name === '.next') {
        for (const sub of ['cache', 'dev']) {
          const p = path.join(full, sub);
          if (fs.existsSync(p)) found.push({ path: p, kind: sub === 'dev' ? 'Next.js dev-server cache' : 'Next.js build cache', project: path.basename(dir) });
        }
      } else if (!e.name.startsWith('.')) walk(full, depth + 1);
    }
  };
  const dirs = ROOT ? [ROOT] : [...new Set([...config.services.map(svcDir), ...(snap?.detected || []).map((d) => d.project)])];
  for (const dir of dirs) walk(dir, ROOT ? 0 : 1);
  for (let i = found.length - 1; i >= 0; i--) if (found.findIndex((f) => f.path === found[i].path) !== i) found.splice(i, 1);
  for (const [p, kind] of [
    [path.join(HOME, '.npm/_cacache'), 'npm download cache'],
    [path.join(HOME, 'Library/Caches/ms-playwright-mcp'), 'Playwright MCP profiles'],
    [path.join(HOME, 'Library/Caches/Google/Chrome'), 'Chrome cache'],
  ]) if (fs.existsSync(p)) found.push({ path: p, kind, project: '~' });
  await Promise.all(found.map(async (f) => { const r = await run('du', ['-sk', f.path], 30000); f.size = +(r.out.split(/\s/)[0] || 0) * 1024; }));
  cacheCache = { t: Date.now(), list: found.sort((a, b) => b.size - a.size) };
  return cacheCache.list;
}
async function clearCache(p) {
  const hit = (await caches()).find((c) => c.path === p);
  if (!hit) return { ok: false, msg: 'Unknown cache path.' };
  if (hit.kind === 'Next.js dev-server cache') {
    const svc = [...(snap?.services || []), ...(snap?.detected || [])].find((s) => path.basename(s.project || svcDir(s)) === hit.project && (s.running || s.starting));
    if (svc) return { ok: false, msg: `Stop ${svc.name} first; deleting its cache while it runs can break it.` };
  }
  fs.rmSync(p, { recursive: true, force: true });
  cacheCache.t = 0;
  return { ok: true, msg: `Cleared ${hit.kind} (${hit.project}).` };
}

// ---------- Claude sessions ----------
function readChunk(file, start, len) {
  const fd = fs.openSync(file, 'r'); const buf = Buffer.alloc(len);
  const n = fs.readSync(fd, buf, 0, len, start); fs.closeSync(fd);
  return buf.subarray(0, n).toString('utf8');
}
function promptText(o) {
  if (o.type !== 'user' || o.isMeta || o.isSidechain) return null;
  const c = o.message && o.message.content;
  const t = typeof c === 'string' ? c : Array.isArray(c) ? (c.find((x) => x.type === 'text') || {}).text : null;
  if (o.origin && o.origin.kind && o.origin.kind !== 'human') return null;
  if (!t || /^\s*</.test(t) || /^\[Request interrupted|^This session is being continued/.test(t)) return null;
  return t.replace(/\s+/g, ' ').trim().slice(0, 160);
}
// Walk the file backwards in 1 MB chunks (tool output makes tails huge) until a typed prompt shows up.
function lastPrompt(file, size) {
  const fd = fs.openSync(file, 'r'); let pos = size, carry = Buffer.alloc(0), found = null;
  try {
    while (pos > 0 && !found && size - pos < 24 * MB) {
      const len = Math.min(MB, pos); pos -= len;
      const chunk = Buffer.alloc(len); fs.readSync(fd, chunk, 0, len, pos);
      let buf = Buffer.concat([chunk, carry]);
      const nl = pos > 0 ? buf.indexOf(10) : -1;
      carry = nl >= 0 ? buf.subarray(0, nl) : Buffer.alloc(0);
      const lines = buf.subarray(nl + 1).toString('utf8').split('\n');
      for (let i = lines.length - 1; i >= 0 && !found; i--) {
        if (!lines[i].includes('"type":"user"')) continue;
        try { found = promptText(JSON.parse(lines[i])); } catch {}
      }
    }
  } finally { fs.closeSync(fd); }
  return found;
}
let sessCache = { t: 0, list: [] };
function sessions() {
  if (Date.now() - sessCache.t < 15000) return sessCache.list;
  const base = path.join(HOME, '.claude/projects'); const files = [];
  for (const d of fs.existsSync(base) ? fs.readdirSync(base) : []) {
    const dir = path.join(base, d);
    let ents; try { ents = fs.readdirSync(dir); } catch { continue; }
    for (const f of ents) if (f.endsWith('.jsonl')) { const full = path.join(dir, f); const st = fs.statSync(full); files.push({ full, id: f.slice(0, -6), mtime: st.mtimeMs, size: st.size }); }
  }
  files.sort((a, b) => b.mtime - a.mtime);
  const out = [];
  for (const f of files.slice(0, 40)) {
    let cwd = '', first = null, last = null;
    for (const l of readChunk(f.full, 0, 256 * 1024).split('\n')) { try { const o = JSON.parse(l); if (!cwd && o.cwd) cwd = o.cwd; first ||= promptText(o); if (cwd && first) break; } catch {} }
    last = lastPrompt(f.full, f.size);
    if (!first && !last) continue;
    out.push({ id: f.id, mtime: f.mtime, size: f.size, cwd, first, last,
      cmd: `cd ${JSON.stringify(cwd || HOME)} && claude --resume ${f.id}` });
    if (out.length >= 20) break;
  }
  sessCache = { t: Date.now(), list: out };
  return out;
}

// ---------- databases ----------
function findPsql() {
  const pg = config.postgres || {};
  const pgDirs = (base) => { try { return fs.readdirSync(base).sort().reverse().map((v) => path.join(base, v, 'bin/psql')); } catch { return []; } };
  const tries = [pg.psql, ...(process.env.PATH || '').split(':').map((d) => path.join(d, 'psql')), '/opt/homebrew/bin/psql', '/usr/local/bin/psql',
    '/Applications/Postgres.app/Contents/Versions/latest/bin/psql', ...pgDirs('/Library/PostgreSQL'), ...pgDirs('/opt/homebrew/opt').filter((p) => p.includes('postgresql'))];
  return tries.find((p) => p && fs.existsSync(p));
}
async function databases() {
  const pg = config.postgres; const res = { postgres: null, redis: null, docker: null };
  const psql = pg && findPsql();
  const pgPort = String((pg && pg.port) || 5432);
  if (psql && Object.values(await ports()).some((p) => p.includes(pgPort))) {
    const env = pg.password ? { PGPASSWORD: pg.password } : undefined; // otherwise psql uses ~/.pgpass / PGPASSWORD / trust auth
    const r = await run(psql, ['-w', '-U', pg.user || process.env.PGUSER || ME, '-d', pg.db || 'postgres', '-h', 'localhost', '-p', pgPort, '-tAF', '|', '-c',
      "select (select count(*) from pg_stat_activity), current_setting('shared_buffers'), current_setting('work_mem'), current_setting('max_connections')"], 5000, env);
    if (r.ok) { const [conns, sb, wm, mc] = r.out.trim().split('|'); res.postgres = { conns: +conns, shared_buffers: sb, work_mem: wm, max_connections: +mc }; }
    else res.postgres = { error: r.err.split('\n')[0] + ' (set user/db/password under "postgres" in config.json)' };
  }
  const rc = await run('redis-cli', ['info', 'memory'], 3000);
  if (rc.ok) {
    const g = (k) => (rc.out.match(new RegExp(k + ':(\\S+)')) || [])[1];
    res.redis = { used: g('used_memory_human'), peak: g('used_memory_peak_human'), maxmemory: g('maxmemory_human'), policy: g('maxmemory_policy') };
  }
  const dk = await run('docker', ['stats', '--no-stream', '--format', '{{.Name}}|{{.MemUsage}}|{{.CPUPerc}}'], 8000);
  res.docker = dk.ok ? dk.out.trim().split('\n').filter(Boolean).map((l) => { const [name, mem, cpu] = l.split('|'); return { name, mem, cpu }; }) : null;
  return res;
}

// ---------- level (same rules as the page) ----------
function level(s) {
  const m = s.mem, f = s.forecast;
  if ((m.freePct >= 0 && m.freePct < 12) || (f.minutesLeft != null && f.minutesLeft < 5)) return 'bad';
  if ((m.freePct >= 0 && m.freePct < 25) || (f.minutesLeft != null && f.minutesLeft < 20)) return 'warn';
  return 'ok';
}
const gb = (b) => (b / GB).toFixed(1) + ' GB';
const mbOrGb = (b) => b >= GB ? gb(b) : Math.round(b / MB) + ' MB';

// ---------- 24 h history on disk ----------
const DATA_DIR = path.join(STATE_DIR, 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });
const HIST_FILE = path.join(DATA_DIR, 'history.jsonl');
const EVENTS_FILE = path.join(DATA_DIR, 'events.jsonl');
const DAY = 24 * 3600 * 1000;
const readJsonl = (f) => { try { return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { return []; } };
let HIST24 = readJsonl(HIST_FILE).filter((h) => Date.now() - h.t < DAY);
fs.writeFileSync(HIST_FILE, HIST24.map((h) => JSON.stringify(h)).join('\n') + (HIST24.length ? '\n' : ''));
let lastPersist = 0, lastTrim = Date.now();
function persistHistory(s) {
  if (s.t - lastPersist < 30000) return;
  lastPersist = s.t;
  const h = SYS_HIST[SYS_HIST.length - 1];
  const point = { ...h, claude: s.claude.reduce((a, c) => a + c.rss, 0), svc: [...s.services, ...s.detected].filter((x) => x.running).map((x) => x.label) };
  HIST24.push(point);
  fs.appendFileSync(HIST_FILE, JSON.stringify(point) + '\n');
  if (s.t - lastTrim > 3600000) {
    lastTrim = s.t; HIST24 = HIST24.filter((x) => s.t - x.t < DAY);
    fs.writeFileSync(HIST_FILE, HIST24.map((x) => JSON.stringify(x)).join('\n') + '\n');
  }
}
function rangeHistory(r) {
  const ms = { '10m': 10 * 60000, '1h': 3600000, '6h': 6 * 3600000, '24h': DAY }[r] || 600000;
  const now = Date.now();
  let pts = r === '10m' ? SYS_HIST.map(({ avail, ...x }) => x) : HIST24.filter((x) => now - x.t <= ms).map(({ avail, ...x }) => x);
  if (pts.length > 400) { const k = Math.ceil(pts.length / 400); pts = pts.filter((_, i) => i % k === 0); }
  return { from: now - ms, to: now, points: pts, events: EVENTS.filter((e) => now - e.t <= ms).map((e) => ({ t: e.t, title: e.title, likely: e.likely })) };
}

// ---------- crash reports ----------
let EVENTS = readJsonl(EVENTS_FILE).slice(-100);
function addEvent(e) {
  EVENTS.push(e); if (EVENTS.length > 100) EVENTS = EVENTS.slice(-100);
  fs.writeFileSync(EVENTS_FILE, EVENTS.map((x) => JSON.stringify(x)).join('\n') + '\n');
}
function sessionFor(cwd, before) {
  if (!cwd) return null;
  const dir = path.join(HOME, '.claude/projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
  let best = null;
  try {
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith('.jsonl')) continue;
      const m = fs.statSync(path.join(dir, f)).mtimeMs;
      if (m <= before + 60000 && (!best || m > best.m)) best = { id: f.slice(0, -6), m };
    }
  } catch {}
  return best && `cd ${JSON.stringify(cwd)} && claude --resume ${best.id}`;
}
function detectExits(prev, cur) {
  const now = cur.t;
  const lv = level(prev);
  const tight = lv !== 'ok';
  const context = {
    memFreePct: prev.mem.freePct, memUsed: prev.mem.used, minutesLeft: prev.forecast.minutesLeft,
    top: prev.top.slice(0, 8).map((p) => ({ name: p.name, group: p.group, rss: p.rss })),
    running: prev.services.filter((x) => x.running).map((x) => x.name),
    claudeCount: prev.claude.length, claudeRss: prev.claude.reduce((a, c) => a + c.rss, 0),
  };
  const curClaude = new Set(cur.claude.map((c) => c.pid));
  for (const c of prev.claude) {
    if (curClaude.has(c.pid)) continue;
    if (recentKills.has(c.pid)) continue; // stopped from DevMon
    const big = c.rss > 1.5 * GB;
    const ev = { t: now, kind: 'claude', pid: c.pid, title: `Claude session ended (${short(c.cwd)})`, cwd: c.cwd, rss: c.rss, growth: c.growth,
      likely: tight || big, reason: tight ? `memory was ${lv === 'bad' ? 'critical' : 'tight'} (${prev.mem.freePct}% free)` : big ? `the session was using ${gb(c.rss)}` : 'memory was fine, probably closed normally',
      resume: sessionFor(c.cwd, now), ...context };
    checkJetsam(ev);
  }
  for (const s of prev.services) {
    const now2 = cur.services.find((x) => x.id === s.id);
    const wasUp = s.running || s.managed, isUp = now2 && (now2.running || now2.starting || now2.managed);
    if (!wasUp || isUp) continue;
    if (recentStops[s.id] && now - recentStops[s.id] < 120000) continue;
    let logTail = [];
    try { logTail = readChunk(path.join(LOG_DIR, s.id + '.log'), Math.max(0, fs.statSync(path.join(LOG_DIR, s.id + '.log')).size - 4000), 4000).split('\n').filter((l) => l.trim()).slice(-8); } catch {}
    const ev = { t: now, kind: 'service', id: s.id, title: `${s.name} ${s.running ? 'stopped unexpectedly' : 'failed to start'}`, rss: s.rss, growth: s.growth, logTail,
      likely: tight || s.rss > s.capMb * MB, reason: tight ? `memory was tight (${prev.mem.freePct}% free)` : s.rss > s.capMb * MB ? `it was over its ${s.capMb} MB limit (${mbOrGb(s.rss)})` : 'see its log', ...context };
    checkJetsam(ev);
  }
}
// Ask macOS whether it killed anything for memory in the last few minutes, then store the event.
async function checkJetsam(ev) {
  const r = await run('log', ['show', '--last', '4m', '--style', 'compact', '--predicate',
    '(process == "kernel" AND eventMessage CONTAINS[c] "memorystatus") OR eventMessage CONTAINS[c] "jetsam"'], 25000);
  const lines = r.out.split('\n').filter((l) => /kill|jetsam/i.test(l)).slice(-15);
  ev.macosKills = lines.map((l) => l.slice(0, 260));
  if (lines.some((l) => l.includes(`[${ev.pid}]`) || l.includes(`pid ${ev.pid}`) || l.includes(` ${ev.pid} `))) { ev.likely = true; ev.reason = 'macOS killed it to free memory'; }
  if (ev.kind === 'claude' && !ev.likely) return; // a normal close: don't clutter the list
  addEvent(ev);
  if (ev.likely) notify(`${ev.title}: ${ev.reason}.${ev.resume ? ' Resume command is in DevMon → What crashed.' : ''}`);
}

// ---------- restart a dev server that is over its limit and still growing ----------
const overCount = {}, lastRestart = {};
async function autoRestartCheck(s) {
  if (!config.autoRestart) return;
  for (const svc of s.services) {
    const cfg = config.services.find((x) => x.id === svc.id);
    if (!cfg) continue;
    const factor = cfg.kind === 'java' ? 1.5 : 1.3;
    const over = svc.running && svc.rss > svc.capMb * MB * factor && svc.growth != null && svc.growth > 10;
    overCount[svc.id] = over ? (overCount[svc.id] || 0) + 1 : 0;
    if (overCount[svc.id] >= 6 && Date.now() - (lastRestart[svc.id] || 0) > 15 * 60000) {
      lastRestart[svc.id] = Date.now(); overCount[svc.id] = 0;
      addEvent({ t: Date.now(), kind: 'restart', title: `Restarted ${svc.name}`, likely: false,
        reason: `it was at ${mbOrGb(svc.rss)} (limit ${svc.capMb} MB) and growing ${Math.round(svc.growth)} MB/min` });
      notify(`Restarted ${svc.name}: ${mbOrGb(svc.rss)} and still growing.`);
      restartService(svc.id);
    }
  }
}

// ---------- work profiles ----------
let profileJob = null;
async function applyProfile(id) {
  const prof = config.profiles.find((p) => p.id === id);
  if (!prof) return { ok: false, msg: 'Unknown profile' };
  if (profileJob && profileJob.running) return { ok: false, msg: 'Already switching, wait a moment' };
  profileJob = { id, name: prof.name, running: true, step: 'Stopping servers not in this profile', started: Date.now() };
  (async () => {
    try {
      for (const s of snap.services) if ((s.running || s.starting) && !prof.services.includes(s.id)) await stopService(s.id);
      await new Promise((r) => setTimeout(r, 3000));
      // start one at a time (Java backends first) so memory doesn't spike all at once
      const isJava = (id) => config.services.find((x) => x.id === id)?.kind === 'java';
      const order = [...prof.services].sort((a, b) => isJava(b) - isJava(a));
      for (const sid of order) {
        const cfg = config.services.find((x) => x.id === sid);
        const st = snap.services.find((x) => x.id === sid);
        if (!cfg || (st && (st.running || st.starting))) continue;
        profileJob.step = `Starting ${cfg.name}`;
        await startService(sid);
        for (let i = 0; i < 90; i++) {
          await new Promise((r) => setTimeout(r, 2000));
          const pm = await ports(true);
          if (Object.values(pm).some((p) => p.includes(String(cfg.port)))) break;
        }
      }
      profileJob = { ...profileJob, running: false, step: 'Done' };
    } catch (e) { profileJob = { ...profileJob, running: false, step: 'Failed: ' + e.message }; }
  })();
  return { ok: true, msg: `Switching to "${prof.name}". Servers start one at a time.` };
}

// ---------- Chrome tabs (AppleScript/JXA; first use asks for Automation permission) ----------
async function jxa(code) {
  const r = await run('osascript', ['-l', 'JavaScript', '-e', code], 15000);
  if (!r.ok) throw new Error(/not allowed|-1743/i.test(r.err) ? 'Allow DevMon (node) to control Google Chrome: System Settings → Privacy & Security → Automation.' : r.err.split('\n')[0]);
  return JSON.parse(r.out || 'null');
}
async function chromeTabs() {
  const res = await jxa(`(() => { const c = Application('Google Chrome'); if (!c.running()) return null;
    return c.windows().map((w, wi) => w.tabs().map((t) => ({ id: t.id(), title: t.title(), url: t.url(), w: wi }))).flat(); })()`);
  if (!res) return { running: false, tabs: [] };
  const seen = new Set();
  for (const t of res) { t.local = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?/.test(t.url); t.dup = seen.has(t.url); seen.add(t.url); }
  return { running: true, tabs: res };
}
async function closeTabs(ids) {
  ids = (ids || []).map(Number).filter(Boolean);
  if (!ids.length) return { ok: false, msg: 'No tabs given' };
  const n = await jxa(`(() => { const ids = ${JSON.stringify(ids)}; const c = Application('Google Chrome'); let n = 0;
    for (const w of c.windows()) for (const t of w.tabs()) if (ids.includes(t.id())) { t.close(); n++; } return n; })()`);
  return { ok: true, msg: `Closed ${n} tab(s).` };
}

// ---------- Claude Code integration (status line + hooks) ----------
const BLOCKED = [];
const HOOK_CALLS = { pretool: 0, prompt: 0, lastPretool: 0, lastPrompt: 0 };
function claudeHooksInstalled() {
  try { const t = fs.readFileSync(path.join(HOME, '.claude/settings.json'), 'utf8'); const has = (f) => t.includes(path.join(__dirname, 'claude', f)) || new RegExp('devmon[^/"]*/(app/)?claude/' + f.replace('.', '\\.')).test(t); return { statusLine: has('statusline.sh'), guard: has('pretool.sh'), prompt: has('prompt.sh') }; }
  catch { return {}; }
}
const ESC = (n) => `\x1b[${n}m`;
function statusLineText(pid) {
  const s = snap; if (!s) return 'DevMon starting…';
  const lv = level(s), col = lv === 'ok' ? 32 : lv === 'warn' ? 33 : 31;
  const pct = Math.round(100 * s.mem.used / s.mem.total);
  let out = `${ESC(col)}● RAM ${pct}%${ESC(0)}${ESC(2)} · ${s.mem.freePct}% free${ESC(0)}`;
  if (s.forecast.minutesLeft != null) out += ` ${ESC(31)}⚠ runs out in ~${Math.round(s.forecast.minutesLeft)} min${ESC(0)}`;
  const me = s.claude.find((c) => c.pid === pid);
  if (me) out += `${ESC(2)} · this chat ${ESC(0)}${me.rss > 1.5 * GB ? ESC(31) : me.rss > GB ? ESC(33) : ''}${mbOrGb(me.rss)}${ESC(0)}${me.growth > 15 ? `${ESC(33)} ↑${Math.round(me.growth)}MB/min${ESC(0)}` : ''}`;
  if (s.claude.length > 1) out += `${ESC(2)} · ${s.claude.length} chats ${mbOrGb(s.claude.reduce((a, c) => a + c.rss, 0))}${ESC(0)}`;
  const run = [...s.services, ...s.detected].filter((x) => x.running);
  if (run.length) out += `${ESC(2)} · ${run.map((x) => x.label).join('+')} ${mbOrGb(run.reduce((a, x) => a + x.rss, 0))}${ESC(0)}`;
  return out;
}
const HEAVY = [
  [/\bmvnw?\b[^|;&]*\b(test|verify|package|install)\b/, 'a Maven build/test run', 2.0],
  [/\bmvnw?\b[^|;&]*spring-boot:run/, 'a Spring Boot app', 1.3],
  [/\bmvnw?\b[^|;&]*\bcompile\b/, 'a Maven compile', 1.2],
  [/\bgradlew?\b/, 'a Gradle build', 2.0],
  [/\bnext build\b|\b(npm|pnpm|yarn) (run )?build\b/, 'a Next.js production build', 3.0],
  [/\bnext dev\b|\b(npm|pnpm|yarn) (run )?dev\b/, 'a Next.js dev server', 1.5],
  [/playwright test|test:e2e/, 'a Playwright test run', 1.5],
  [/\b(vitest|jest)\b|\b(npm|pnpm|yarn) (run )?test\b/, 'a JS test run', 1.2],
  [/\bdocker (build|compose)\b/, 'a Docker build', 2.0],
  [/\bcargo (build|test|run)\b/, 'a Rust build', 2.0],
  [/\bxcodebuild\b/, 'an Xcode build', 3.0],
  [/\b(pytest|tox)\b/, 'a Python test run', 1.0],
];
function suggestions(s, pid) {
  const out = [];
  for (const x of [...s.services, ...s.detected].filter((v) => v.running)) out.push(`stop ${x.name} (${mbOrGb(x.rss)}) if not needed: curl -s -XPOST -H 'X-DevMon: 1' -H 'Content-Type: application/json' localhost:7777/api/service/stop -d '{"id":"${x.id}"}'`);
  for (const c of s.claude.filter((c) => c.pid !== pid && c.idleMin >= 20)) out.push(`ask the user to close the idle Claude session in ${short(c.cwd)} (${mbOrGb(c.rss)}, idle ${c.idleMin} min)`);
  if (s.orphans.length) out.push(`stop ${s.orphans.length} leftover browser/test processes: curl -s -XPOST -H 'X-DevMon: 1' localhost:7777/api/free-memory`);
  const chrome = s.groups.find((g) => g.name === 'Chrome');
  if (chrome && chrome.rss > 1.5 * GB) out.push(`ask the user to close Chrome tabs (Chrome is using ${mbOrGb(chrome.rss)})`);
  return out;
}
function preToolDecision(body, pid) {
  const s = snap; if (!s || !config.guardClaude) return null;
  const cmd = (body.tool_input && body.tool_input.command) || '';
  if (/DEVMON_FORCE=1/.test(cmd)) return null;
  const hit = HEAVY.find(([re]) => re.test(cmd));
  if (!hit) return null;
  const [, what, needGb] = hit;
  const freePct = s.mem.freePct; const availB = freePct >= 0 ? s.mem.total * freePct / 100 : s.mem.total - s.mem.used;
  const mins = s.forecast.minutesLeft;
  const tooLow = (freePct >= 0 && freePct < 12) || (mins != null && mins < 10) || (needGb * GB > availB * 0.9 && freePct < 30);
  if (!tooLow) return null;
  const sug = suggestions(s, pid);
  const reason = `DevMon blocked this: memory is low (${freePct}% free, about ${gb(availB)} available${mins != null ? `, running out in ~${Math.round(mins)} min` : ''}) and ${what} usually needs about ${needGb} GB. Running it now could crash the Mac and this Claude session. ` +
    (sug.length ? `Free memory first, e.g.:\n- ${sug.join('\n- ')}\n` : '') +
    `Then try again. If the user says to run it anyway, prefix the command with DEVMON_FORCE=1.`;
  BLOCKED.push({ t: Date.now(), cmd: cmd.slice(0, 200), what, freePct });
  if (BLOCKED.length > 50) BLOCKED.shift();
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason }, systemMessage: `DevMon: held back ${what}, memory is low (${freePct}% free)` };
}
function promptContext(pid) {
  const s = snap; if (!s) return null;
  const lv = level(s);
  const me = s.claude.find((c) => c.pid === pid);
  const bigMe = me && me.rss > 1.5 * GB;
  if (lv === 'ok' && !bigMe) return null;
  let t = `[DevMon] This Mac (${Math.round(s.mem.total / GB)} GB) is ${lv === 'bad' ? 'critically low' : lv === 'warn' ? 'low' : 'fine'} on memory: ${s.mem.freePct}% free`;
  if (s.forecast.minutesLeft != null) t += `, running out in ~${Math.round(s.forecast.minutesLeft)} min`;
  t += '.';
  if (bigMe) t += ` This Claude session itself uses ${mbOrGb(me.rss)}; suggest the user runs /compact.`;
  if (lv !== 'ok') {
    t += ' Avoid starting builds, test suites or dev servers until memory is freed; tell the user briefly before heavy work.';
    const sug = suggestions(s, pid); if (sug.length) t += ' Options: ' + sug.join('; ') + '.';
  }
  return { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: t } };
}

// ---------- http ----------
function send(res, code, body, type = 'application/json') {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
}
function readBody(req) {
  return new Promise((r) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { try { r(JSON.parse(b || '{}')); } catch { r({}); } }); });
}
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    if (req.method === 'GET') {
      if (url.pathname === '/') return send(res, 200, fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8'), 'text/html; charset=utf-8');
      if (url.pathname === '/favicon.ico') return send(res, 204, '');
      if (url.pathname === '/api/stats') { if (!snap) await sample(); return send(res, 200, snap); }
      if (url.pathname === '/api/caches') return send(res, 200, await caches(url.searchParams.has('refresh')));
      if (url.pathname === '/api/sessions') return send(res, 200, sessions());
      if (url.pathname === '/api/databases') return send(res, 200, await databases());
      if (url.pathname === '/api/history') {
        const h = PROC_HIST.get(+url.searchParams.get('pid'));
        return send(res, 200, h ? { name: h.name, group: h.group, samples: h.samples, growth: slopeMbPerMin(h.samples) } : { samples: [] });
      }
      if (url.pathname === '/api/range') return send(res, 200, rangeHistory(url.searchParams.get('r')));
      if (url.pathname === '/api/events') return send(res, 200, EVENTS.slice().reverse());
      if (url.pathname === '/api/chrome/tabs') { try { return send(res, 200, await chromeTabs()); } catch (e) { return send(res, 200, { error: e.message }); } }
      if (url.pathname === '/api/claude/statusline') return send(res, 200, statusLineText(+url.searchParams.get('pid')), 'text/plain; charset=utf-8');
      if (url.pathname === '/api/log') {
        const s = config.services.find((x) => x.id === url.searchParams.get('id'));
        const f = s && path.join(LOG_DIR, s.id + '.log');
        if (!f || !fs.existsSync(f)) return send(res, 200, '(no log yet: DevMon only logs services it started)', 'text/plain; charset=utf-8');
        const size = fs.statSync(f).size;
        return send(res, 200, readChunk(f, Math.max(0, size - 20000), 20000), 'text/plain; charset=utf-8');
      }
    }
    if (req.method === 'POST') {
      // Custom header => cross-origin requests need a preflight we never answer. Blocks other websites.
      if (req.headers['x-devmon'] !== '1') return send(res, 403, { ok: false, msg: 'forbidden' });
      const b = await readBody(req);
      if (url.pathname === '/api/claude/pretool') { HOOK_CALLS.pretool++; HOOK_CALLS.lastPretool = Date.now(); const d = preToolDecision(b, +url.searchParams.get('pid')); return send(res, 200, d ? JSON.stringify(d) : '', 'application/json'); }
      if (url.pathname === '/api/claude/prompt') { HOOK_CALLS.prompt++; HOOK_CALLS.lastPrompt = Date.now(); const d = promptContext(+url.searchParams.get('pid')); return send(res, 200, d ? JSON.stringify(d) : '', 'application/json'); }
      const routes = {
        '/api/kill': () => kill(b.pid, b.force),
        '/api/kill-group': () => killGroup(b.group),
        '/api/clear-cache': () => clearCache(b.path),
        '/api/purge': () => purge(),
        '/api/free-memory': () => freeMemory(false),
        '/api/service/start': () => startService(b.id),
        '/api/service/stop': () => stopService(b.id),
        '/api/service/restart': () => restartService(b.id),
        '/api/service/adopt': () => adoptService(b.id),
        '/api/claude/install': async () => require('./claude/install-hooks.js')(!!b.remove),
        '/api/service/cap': async () => {
          const s = config.services.find((x) => x.id === b.id); const v = Math.round(+b.capMb);
          if (!s || !(v >= 256 && v <= 8192)) return { ok: false, msg: 'Limit must be 256–8192 MB' };
          s.capMb = v; saveConfig(); return { ok: true, msg: `${s.name}: limit set to ${v} MB (applies on next start)` };
        },
        '/api/profile': () => applyProfile(b.id),
        '/api/chrome/close': async () => { try { return await closeTabs(b.ids); } catch (e) { return { ok: false, msg: e.message }; } },
        '/api/events/clear': async () => { EVENTS = []; fs.writeFileSync(EVENTS_FILE, ''); return { ok: true, msg: 'Cleared' }; },
        '/api/settings': async () => {
          if (typeof b.autoCleanup === 'boolean') config.autoCleanup = b.autoCleanup;
          if (typeof b.notify === 'boolean') config.notify = b.notify;
          if (typeof b.autoRestart === 'boolean') config.autoRestart = b.autoRestart;
          if (typeof b.guardClaude === 'boolean') config.guardClaude = b.guardClaude;
          saveConfig(); return { ok: true, msg: 'Saved' };
        },
      };
      if (routes[url.pathname]) { const r = await routes[url.pathname](); setTimeout(() => sample().catch(() => {}), 500); return send(res, 200, r); }
    }
    send(res, 404, { ok: false, msg: 'not found' });
  } catch (e) { send(res, 500, { ok: false, msg: e.message }); }
});

let sampling = false;
setInterval(async () => { if (sampling) return; sampling = true; try { await sample(); } catch (e) { console.error(e); } sampling = false; }, 5000);
server.listen(PORT, '127.0.0.1', () => { console.log(`DevMon → http://localhost:${PORT}  (settings: ${CONFIG_FILE})`); sample().catch(console.error); });
