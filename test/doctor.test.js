// devmon doctor: each problem it should catch, against a throwaway home folder
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { tempDir, ROOT } = require('./helpers');
const http = require('http');
const doctor = require('../lib/doctor.js');

const freePort = () => new Promise((res) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
const find = (list, what) => list.find((x) => x.what === what);

test('a fresh machine: nothing broken, only suggestions', async () => {
  const home = tempDir('doc-home');
  const list = await doctor.checks({ home, stateDir: path.join(home, '.devmon'), port: await freePort(), appDir: ROOT, hooksStatus: {} });
  assert.equal(list.filter((x) => x.level === 'fail').length, 0, doctor.print(list, false));
  assert.equal(find(list, 'Server').level, 'warn');
  assert.equal(find(list, 'Start at login').fix, 'devmon install');
});

test('catches a broken config, a moved install, a taken port and stale hooks', async () => {
  const home = tempDir('doc-broken'), state = path.join(home, '.devmon');
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(path.join(state, 'config.json'), '{ "port": 7777, ');
  const linux = process.platform === 'linux';
  const unit = linux ? path.join(home, '.config/systemd/user/devmon.service') : path.join(home, 'Library/LaunchAgents/local.devmon.server.plist');
  fs.mkdirSync(path.dirname(unit), { recursive: true });
  fs.writeFileSync(unit, linux ? 'ExecStart=/usr/bin/node /gone/devmon/server.js\n' : '<array><string>/usr/bin/node</string><string>/gone/devmon/server.js</string></array>');
  const other = net.createServer((s) => s.end('HTTP/1.1 404 Not Found\r\n\r\n')).listen(0, '127.0.0.1');
  await new Promise((r) => other.on('listening', r));
  try {
    const list = await doctor.checks({ home, stateDir: state, port: other.address().port, appDir: ROOT,
      hooksStatus: { claude: { name: 'Claude Code', present: true, guard: true, prompt: true, missing: ['/gone/devmon/claude/pretool.sh'] }, gemini: { name: 'Gemini CLI', present: true, guard: false, prompt: false, missing: [] } } });
    assert.equal(find(list, 'Settings').level, 'fail');
    assert.match(find(list, 'Start at login').detail, /no longer exists/);
    assert.match(find(list, 'Server').detail, /used by another program/);
    assert.equal(find(list, 'Claude Code').fix, 'devmon hooks claude');
    assert.equal(find(list, 'Gemini CLI').level, 'warn');
    assert.match(doctor.print(list, false), /problem\(s\) to fix/);
  } finally { other.close(); }
});

test('reads the script a LaunchAgent or systemd unit runs', () => {
  assert.equal(doctor.launchTarget('<string>/opt/node</string><string>/Users/me/devmon/server.js</string>'), '/Users/me/devmon/server.js');
  assert.equal(doctor.launchTarget('<string>/Users/me/devmon/menubar/DevMonBar.app/Contents/MacOS/DevMonBar</string>'), '/Users/me/devmon/menubar/DevMonBar.app/Contents/MacOS/DevMonBar');
  assert.equal(doctor.launchTarget('<string>/usr/bin/open</string><string>-W</string><string>-a</string><string>/Users/me/devmon/menubar/DevMonBar.app</string>'), '/Users/me/devmon/menubar/DevMonBar.app');
  assert.equal(doctor.launchTarget('[Service]\nExecStart=/usr/bin/node /home/me/.devmon/app/server.js\n'), '/home/me/.devmon/app/server.js');
});

test('an agent whose guard only watches shell commands is told to reconnect', async () => {
  const home = tempDir('doc-files');
  const list = await doctor.checks({ home, stateDir: path.join(home, '.devmon'), port: await freePort(), appDir: ROOT,
    hooksStatus: { claude: { name: 'Claude Code', present: true, guard: true, prompt: true, files: false, missing: [] } } });
  const c = find(list, 'Claude Code');
  assert.equal(c.level, 'warn'); assert.match(c.detail, /only watches shell commands/); assert.equal(c.fix, 'devmon hooks claude');
});

// a stand-in for the running server: it holds a key in the test's settings folder and proves its answers, like DevMon
const A = require('../lib/auth.js');
function fakeDevMon(stateDir, answer) {
  require('fs').mkdirSync(stateDir, { recursive: true });
  const { token } = A.ensureKeys(stateDir);
  return http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    const sig = req.headers['x-devmon-auth'];
    if (sig) res.setHeader('X-DevMon-Proof', A.proof(token, A.nonceOf(sig)));
    const body = answer(req.url);
    if (body == null) { res.statusCode = 404; return res.end('{}'); }
    res.end(JSON.stringify(body));
  }).listen(0, '127.0.0.1');
}

test('says when DevMon has no Full Disk Access, as reported by the running server', async () => {
  const home = tempDir('doc-fda');
  const srv = fakeDevMon(path.join(home, '.devmon'), (u) => (u === '/api/stats' ? { version: '0.3.0', mem: { freePct: 40 } } : u === '/api/disk-map/access' ? { needed: true, node: '/usr/local/bin/node' } : null));
  await new Promise((r) => srv.on('listening', r));
  try {
    const list = await doctor.checks({ home, stateDir: path.join(home, '.devmon'), port: srv.address().port, appDir: ROOT, hooksStatus: {}, platform: 'darwin' });
    const c = find(list, 'Full Disk Access');
    assert.equal(c.level, 'warn'); assert.match(c.detail, /Desktop, Documents/); assert.match(c.fix, /\/usr\/local\/bin\/node/);
  } finally { srv.close(); }
});

test("says it couldn't check Full Disk Access instead of claiming it's granted", async () => {
  const home = tempDir('doc-fda2');
  const srv = fakeDevMon(path.join(home, '.devmon'), (u) => (u === '/api/stats' ? { version: '0.3.0', mem: { freePct: 40 } } : u === '/api/disk-map/access' ? { needed: false, granted: null, node: '/usr/local/bin/node' } : null));
  await new Promise((r) => srv.on('listening', r));
  try {
    const c = find(await doctor.checks({ home, stateDir: path.join(home, '.devmon'), port: srv.address().port, appDir: ROOT, hooksStatus: {}, platform: 'darwin' }), 'Full Disk Access');
    assert.match(c.detail, /couldn't check/);
  } finally { srv.close(); }
});

test("with no key file, an answer on DevMon's port is not trusted, and doctor says the key is missing", async () => {
  const home = tempDir('doc-nokey');
  // a program that answers like DevMon but proves nothing is not believed: "another program"
  const srv = http.createServer((req, res) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ version: '0.3.0', mem: { freePct: 99 } })); }).listen(0, '127.0.0.1');
  await new Promise((r) => srv.on('listening', r));
  try {
    const c = find(await doctor.checks({ home, stateDir: path.join(home, '.devmon'), port: srv.address().port, appDir: ROOT, hooksStatus: {}, platform: 'darwin' }), 'Server');
    assert.equal(c.level, 'fail'); assert.match(c.detail, /another program/);
  } finally { srv.close(); }
  // a real DevMon (it answers "locked") whose key isn't where this terminal looks
  const locked = http.createServer((req, res) => { res.statusCode = 401; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ ok: false, locked: true })); }).listen(0, '127.0.0.1');
  await new Promise((r) => locked.on('listening', r));
  try {
    const c = find(await doctor.checks({ home, stateDir: path.join(home, '.devmon'), port: locked.address().port, appDir: ROOT, hooksStatus: {}, platform: 'darwin' }), 'Server');
    assert.equal(c.level, 'fail'); assert.match(c.detail, /key isn't in/);
  } finally { locked.close(); }
});
