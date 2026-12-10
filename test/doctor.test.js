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

test('says when DevMon has no Full Disk Access, as reported by the running server', async () => {
  const srv = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/api/stats') return res.end(JSON.stringify({ version: '0.3.0', mem: { freePct: 40 } }));
    if (req.url === '/api/disk-map/access') return res.end(JSON.stringify({ needed: true, node: '/usr/local/bin/node' }));
    res.statusCode = 404; res.end('{}');
  }).listen(0, '127.0.0.1');
  await new Promise((r) => srv.on('listening', r));
  try {
    const home = tempDir('doc-fda');
    const list = await doctor.checks({ home, stateDir: path.join(home, '.devmon'), port: srv.address().port, appDir: ROOT, hooksStatus: {}, platform: 'darwin' });
    const c = find(list, 'Full Disk Access');
    assert.equal(c.level, 'warn'); assert.match(c.detail, /Desktop, Documents/); assert.match(c.fix, /\/usr\/local\/bin\/node/);
  } finally { srv.close(); }
});

test("says it couldn't check Full Disk Access instead of claiming it's granted", async () => {
  const srv = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/api/stats') return res.end(JSON.stringify({ version: '0.3.0', mem: { freePct: 40 } }));
    if (req.url === '/api/disk-map/access') return res.end(JSON.stringify({ needed: false, granted: null, node: '/usr/local/bin/node' }));
    res.statusCode = 404; res.end('{}');
  }).listen(0, '127.0.0.1');
  await new Promise((r) => srv.on('listening', r));
  try {
    const home = tempDir('doc-fda2');
    const c = find(await doctor.checks({ home, stateDir: path.join(home, '.devmon'), port: srv.address().port, appDir: ROOT, hooksStatus: {}, platform: 'darwin' }), 'Full Disk Access');
    assert.match(c.detail, /couldn't check/);
  } finally { srv.close(); }
});
