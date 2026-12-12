// Starts real servers on spare ports: DevMon itself (macOS only, it reads vm_stat, lsof, …) and the demo.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const net = require('net');
const path = require('path');
const vm = require('vm');
const { spawn } = require('child_process');
const { tempDir, ROOT } = require('./helpers');

const mac = process.platform === 'darwin' || process.platform === 'linux'; // DevMon's supported platforms
const freePort = () => new Promise((res) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const children = [];
// a real DevMon locks its API (lib/auth.js): these tests send its key, read from the server's own settings folder
const KEY = {};
const keyFor = (port) => (KEY[port] ? { 'X-DevMon-Token': KEY[port] } : {});
async function startServer(script, env) {
  const child = spawn(process.execPath, [script], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(child);
  for (let i = 0; i < 100; i++) {
    try { await fetch(`http://127.0.0.1:${env.PORT}/`); if (env.DEVMON_HOME) { try { KEY[env.PORT] = fs.readFileSync(path.join(env.DEVMON_HOME, 'token'), 'utf8').trim(); } catch {} } return child; } catch { await sleep(100); }
  }
  throw new Error(`${script} did not start`);
}
test.after(() => { for (const c of children) c.kill(); });

// fetch() drops a custom Host header, so the DNS-rebinding test uses the http module directly
const rawStatus = (port, p, method, headers) => new Promise((res, rej) => {
  const r = require('http').request({ host: '127.0.0.1', port, path: p, method, headers: { ...keyFor(port), ...headers } }, (x) => { x.resume(); res(x.statusCode); });
  r.on('error', rej); r.end(method === 'POST' ? '{}' : undefined);
});
const get = (port, p, headers) => fetch(`http://127.0.0.1:${port}${p}`, { headers: { ...keyFor(port), ...headers } });
const post = (port, p, body, headers = { 'X-DevMon': '1' }) =>
  fetch(`http://127.0.0.1:${port}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...keyFor(port), ...headers }, body: JSON.stringify(body || {}) });

test('the page script parses', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  new vm.Script(html.match(/<script>([\s\S]*?)<\/script>/)[1]);
});

test('DevMon server', { skip: !mac && 'macOS and Linux only' }, async (t) => {
  const port = await freePort(), home = tempDir('http');
  fs.mkdirSync(path.join(home, 'disk-home', '.Trash'), { recursive: true });
  await startServer(path.join(ROOT, 'server.js'), { PORT: String(port), DEVMON_HOME: home, DEVMON_DISK_HOME: path.join(home, 'disk-home'), DEVMON_TRASH: path.join(home, 'disk-home', '.Trash'), CLAUDE_SETTINGS: path.join(home, 'claude.json'), CODEX_HOOKS: path.join(home, 'codex.json'), GEMINI_SETTINGS: path.join(home, 'gemini.json') });

  await t.test('serves the page and a full snapshot', async () => {
    assert.equal((await get(port, '/')).status, 200);
    const s = await (await get(port, '/api/stats')).json();
    for (const k of ['mem', 'cpu', 'disk', 'forecast', 'top', 'claude', 'services', 'detected', 'groups', 'thresholds', 'version', 'hist']) assert.ok(k in s, `missing ${k}`);
    assert.ok(s.mem.total > 0 && s.mem.used > 0);
    assert.ok(s.top.length > 0);
  });

  await t.test('serves the treemap layout script', async () => {
    const r = await get(port, '/treemap.js');
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /^text\/javascript/);
    assert.match(await r.text(), /squarify/);
  });

  await t.test('refuses requests for another host name (DNS rebinding)', async () => {
    assert.equal(await rawStatus(port, '/api/stats', 'GET', { Host: 'evil.example.com' }), 403);
    assert.equal(await rawStatus(port, '/api/settings', 'POST', { Host: `evil.example.com:${port}`, 'X-DevMon': '1', 'Content-Type': 'application/json' }), 403);
    assert.equal(await rawStatus(port, '/api/stats', 'GET', { Host: `localhost:${port}` }), 200);
  });

  await t.test('refuses actions without the X-DevMon header', async () => {
    assert.equal((await post(port, '/api/settings', { notify: false }, {})).status, 403);
    assert.equal((await post(port, '/api/disk-map/remove', { path: '/tmp/x', action: 'trash' }, {})).status, 403);
  });

  await t.test('settings round-trip', async () => {
    const bad = await (await post(port, '/api/config', { thresholds: { warnFreePct: 10, criticalFreePct: 20 } })).json();
    assert.equal(bad.ok, false);
    const ok = await (await post(port, '/api/config', { thresholds: { warnFreePct: 30, criticalFreePct: 15, warnMinutes: 20, criticalMinutes: 5, alertMinutes: 10 } })).json();
    assert.equal(ok.ok, true, ok.msg);
    assert.equal((await (await get(port, '/api/config')).json()).thresholds.warnFreePct, 30);
  });

  await t.test('the Claude hook endpoints answer', async () => {
    const r = await post(port, '/api/claude/pretool?pid=0', { tool_input: { command: 'ls' } });
    assert.equal(r.status, 200);
    assert.equal(await r.text(), ''); // "ls" is never held back
    assert.match(await (await get(port, '/api/claude/statusline?pid=0')).text(), /RAM \d+%/);
  });
});

test('demo server sends every field the page reads from a real server', { skip: !mac && 'macOS and Linux only' }, async () => {
  const realPort = await freePort(), demoPort = await freePort(), home = tempDir('drift');
  await startServer(path.join(ROOT, 'server.js'), { PORT: String(realPort), DEVMON_HOME: home, CLAUDE_SETTINGS: path.join(home, 'claude.json'), CODEX_HOOKS: path.join(home, 'codex.json'), GEMINI_SETTINGS: path.join(home, 'gemini.json') });
  await startServer(path.join(ROOT, 'docs', 'demo', 'demo-server.js'), { PORT: String(demoPort) });
  for (const p of ['/api/stats', '/api/config', '/api/explain', '/api/packages']) {
    const real = await (await get(realPort, p)).json(), demo = await (await get(demoPort, p)).json();
    const missing = Object.keys(real).filter((k) => !(k in demo) && !['host', 'update', 'port', 'file', 'savedPort', 'claudeHooks', 'hookCalls'].includes(k));
    assert.deepEqual(missing, [], `demo ${p} is missing: ${missing.join(', ')}`);
  }
});

test('demo serves the disk map', { skip: !mac && 'macOS and Linux only' }, async () => {
  const port = await freePort();
  await startServer(path.join(ROOT, 'docs', 'demo', 'demo-server.js'), { PORT: String(port) });
  const v = await (await get(port, '/api/disk-map')).json();
  assert.ok(v.tree && v.tree.children.length > 3, 'a tree with several top-level blocks');
  assert.ok(v.disk.total > 0 && v.outside >= 0);
  const kinds = new Set(); const walk = (n) => { kinds.add(n.kind); n.children.forEach(walk); }; walk(v.tree);
  for (const k of ['cache', 'deps', 'devtools', 'docs', 'media', 'trash']) assert.ok(kinds.has(k), `demo has a ${k} block`);
  assert.equal((await get(port, '/treemap.js')).status, 200);
});

test('devmon guard and status, for tools without hooks', { skip: !mac && 'macOS and Linux only' }, async () => {
  const port = await freePort(), home = tempDir('cli');
  const env = { PORT: String(port), DEVMON_HOME: home, DEVMON_SIMULATE_FREE: '8', CLAUDE_SETTINGS: path.join(home, 'claude.json'), CODEX_HOOKS: path.join(home, 'codex.json'), GEMINI_SETTINGS: path.join(home, 'gemini.json') };
  await startServer(path.join(ROOT, 'server.js'), env);
  for (let i = 0; i < 50 && !(await (await get(port, '/api/stats')).json()).mem; i++) await sleep(100); // first sample
  const { spawnSync } = require('child_process');
  const cli = (...a) => spawnSync(process.execPath, [path.join(ROOT, 'bin', 'devmon.js'), ...a], { env: { ...process.env, ...env }, encoding: 'utf8' });

  const held = cli('guard', '--', 'npm', 'run', 'build');
  assert.equal(held.status, 2);
  assert.match(held.stderr, /memory is low \(8% free/);
  assert.match(held.stderr, /devmon guard --force/);
  assert.doesNotMatch(held.stderr, /Claude session/);
  assert.equal(cli('guard', '--check', '--', 'ls').status, 0); // light commands go through
  assert.equal(cli('guard', '--', process.execPath, '-e', 'process.exit(5)').status, 5); // exit code is passed on
  assert.equal(cli('guard', '--force', '--check', '--', 'npm', 'run', 'build').status, 0);
  assert.equal(cli('guard', '--check', '--', 'npm', 'run', 'build').status, 2);

  const st = JSON.parse(cli('status', '--json').stdout);
  assert.equal(st.freePct, 8);
  assert.equal(st.level, 'critical');
  assert.ok(Array.isArray(st.servers) && Array.isArray(st.sessions));

  // DevMon not running: never block
  const off = spawnSync(process.execPath, [path.join(ROOT, 'bin', 'devmon.js'), 'guard', '--check', '--', 'npm', 'run', 'build'], { env: { ...process.env, ...env, PORT: String(await freePort()) }, encoding: 'utf8' });
  assert.equal(off.status, 0);
});

test('a plain GET never starts a scan of another place', { skip: !mac && 'macOS and Linux only' }, async () => {
  const port = await freePort();
  const dir = tempDir('http-place');
  await startServer(path.join(ROOT, 'server.js'), { PORT: String(port), DEVMON_HOME: tempDir('http-place-state'), DEVMON_DISK_HOME: tempDir('http-place-home'), DEVMON_TRASH: tempDir('http-place-trash'), CLAUDE_SETTINGS: path.join(tempDir('http-place-cs'), 's.json') });
  const r1 = await (await get(port, '/api/disk-map?root=' + encodeURIComponent(dir))).json();
  assert.equal(r1.idle, true, 'it only says nothing is measured yet');
  await new Promise((r) => setTimeout(r, 300));
  assert.equal((await (await get(port, '/api/disk-map?root=' + encodeURIComponent(dir))).json()).idle, true, 'and still nothing started');
});

test('demo serves disk map places and a view-only drive', { skip: !mac && 'macOS and Linux only' }, async () => {
  const port = await freePort();
  await startServer(path.join(ROOT, 'docs', 'demo', 'demo-server.js'), { PORT: String(port) });
  const places = await (await get(port, '/api/disk-map/places')).json();
  assert.deepEqual(places.map((p) => p.kind), ['home', 'disk', 'drive']);
  const drive = places[2];
  const v = await (await get(port, '/api/disk-map?root=' + encodeURIComponent(drive.path))).json();
  assert.equal(v.viewOnly, true); assert.equal(v.root, drive.path);
  const all = []; const walk = (n) => { all.push(n); n.children.forEach(walk); }; walk(v.tree);
  assert.ok(all.length > 3 && all.every((n) => n.action === null));
  const home = await (await get(port, '/api/disk-map')).json();
  const kinds = new Set(); const w2 = (n) => { kinds.add(n.kind); n.children.forEach(w2); }; w2(home.tree);
  for (const k of ['devtools', 'backups', 'games']) assert.ok(kinds.has(k), `demo has a ${k} block`);
});

test('demo serves a security scan', { skip: !mac && 'macOS and Linux only' }, async () => {
  const port = await freePort();
  await startServer(path.join(ROOT, 'docs', 'demo', 'demo-server.js'), { PORT: String(port) });
  const v = await (await get(port, '/api/security')).json();
  const levels = new Set(v.items.map((i) => i.level));
  for (const l of ['high', 'medium', 'low', null]) assert.ok(levels.has(l), `a ${l} item`);
  assert.ok(v.items.every((i) => i.id && i.kind && i.label && Array.isArray(i.reasons)));
  assert.ok(v.quarantine.length >= 1 && v.quarantine[0].qid);
});

test('demo serves running programs in the security view', { skip: !mac && 'macOS and Linux only' }, async () => {
  const port = await freePort();
  await startServer(path.join(ROOT, 'docs', 'demo', 'demo-server.js'), { PORT: String(port) });
  const v = await (await get(port, '/api/security')).json();
  assert.ok(v.programs.fine > 0 && v.programs.items.some((i) => i.level === 'high') && v.programs.items.some((i) => !i.mine));
});

test('leftover: a restarted copy waits for the old one to let go of the port', { skip: !mac && 'macOS and Linux only' }, async () => {
  const port = await freePort(), home = tempDir('restart');
  const blocker = require('net').createServer().listen(port, '127.0.0.1');
  await new Promise((r) => blocker.on('listening', r));
  setTimeout(() => blocker.close(), 1200); // the old copy takes a moment to close
  const child = spawn(process.execPath, [path.join(ROOT, 'server.js')], { env: { ...process.env, PORT: String(port), DEVMON_HOME: home, DEVMON_RESTARTED: '1',
    CLAUDE_SETTINGS: path.join(home, 'claude.json'), CODEX_HOOKS: path.join(home, 'codex.json'), GEMINI_SETTINGS: path.join(home, 'gemini.json') }, stdio: 'ignore' });
  children.push(child);
  let up = false;
  for (let i = 0; i < 60 && !up; i++) { await sleep(100); try { up = (await fetch(`http://127.0.0.1:${port}/api/stats`, { signal: AbortSignal.timeout(500), headers: { 'X-DevMon-Token': fs.readFileSync(path.join(home, 'token'), 'utf8').trim() } })).ok; } catch {} }
  assert.equal(child.exitCode, null, 'still running'); assert.ok(up, 'answers once the port is free');
});
