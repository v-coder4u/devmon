// `devmon security …` against a test server on a free port (the CLI is run as a real process).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const H = require('./helpers.js');
const { EICAR } = require('./scan-fixtures.js');

const S = H.loadServer('cli-sec');
Object.assign(S._scanHooks, { platform: 'linux', tempRoots: null });
let port;
test.before(() => new Promise((res) => S.server.listen(0, '127.0.0.1', () => { port = S.server.address().port; res(); })));
test.after(() => S.server.close());

const cli = (...args) => new Promise((res) => execFile(process.execPath, [path.join(H.ROOT, 'bin/devmon.js'), 'security', ...args],
  { env: { ...process.env, PORT: String(port), DEVMON_HOME: S.STATE_DIR } }, (e, out, err) => res({ code: e ? e.code : 0, out, err })));

test('scan a file: findings printed, exit code 1, and --json gives the job', async () => {
  const f = path.join(H.tempDir('cli'), 'eicar.com'); fs.writeFileSync(f, EICAR);
  const r = await cli('scan', '--file', f);
  assert.strictEqual(r.code, 1, r.err);
  assert.match(r.out, /EICAR_Test_File/);
  assert.match(r.out, /HIGH/);
  const j = await cli('scan', '--file', f, '--json');
  const v = JSON.parse(j.out);
  assert.ok(v.found.some((x) => x.rule === 'EICAR_Test_File'));
});

test('a clean folder exits 0', async () => {
  const d = H.tempDir('clean'); fs.writeFileSync(path.join(d, 'a.txt'), 'hello');
  const r = await cli('scan', '--folder', d);
  assert.strictEqual(r.code, 0, r.out + r.err);
  assert.match(r.out, /Nothing found/);
});

test('incidents, quarantine list and status', async () => {
  const inc = JSON.parse((await cli('incidents', '--json')).out);
  assert.ok(inc.items.some((i) => i.rule === 'EICAR_Test_File'));
  assert.strictEqual(inc.chain.ok, true);
  const q = await cli('quarantine', 'list');
  assert.strictEqual(q.code, 0);
  const s = await cli('status');
  assert.strictEqual(s.code, 0);
  assert.match(s.out, /On-demand file scanning\s+active/);
  assert.match(s.out, /Real-time file protection\s+not available/);
  assert.match(s.out, /Incident log\s+intact/);
});

test('wrong usage explains itself with exit code 2', async () => {
  const r = await cli('scan', '--everything');
  assert.strictEqual(r.code, 2);
  assert.match(r.err + r.out, /--file|--folder/);
});

test('names from scanned files cannot send terminal control codes', async () => {
  const { zip } = require('./scan-fixtures.js');
  const d = H.tempDir('esc'); fs.writeFileSync(path.join(d, 'x.zip'), zip([{ name: 'a\x1b[2K\x1b]52;c;aGk=\x07.com', data: EICAR }]));
  const r = await cli('scan', '--folder', d);
  assert.match(r.out, /EICAR_Test_File/);
  assert.ok(!/[\x1b\x07]/.test(r.out), JSON.stringify(r.out));
});

test('devmon opens the dashboard through a private file, so the sign-in code never shows in a process list', async () => {
  const dir = H.tempDir('opener'), log = path.join(dir, 'args'), copy = path.join(dir, 'page');
  const opener = path.join(dir, 'opener.sh');
  fs.writeFileSync(opener, `#!/bin/sh\nprintf '%s' "$*" > '${log}'\ncp "$1" '${copy}'\nstat -f %Lp "$1" > '${copy}.mode' 2>/dev/null || stat -c %a "$1" > '${copy}.mode'\n`, { mode: 0o755 });
  const r = await new Promise((res) => execFile(process.execPath, [path.join(H.ROOT, 'bin/devmon.js'), 'start'],
    { env: { ...process.env, PORT: String(port), DEVMON_HOME: S.STATE_DIR, DEVMON_OPENER: opener } }, (e, out, err) => res({ code: e ? e.code : 0, out, err })));
  assert.equal(r.code, 0, r.err);
  const args = fs.readFileSync(log, 'utf8');
  assert.ok(!/[0-9a-f]{32}/.test(args), `the code was on the command line: ${args}`);
  assert.match(fs.readFileSync(copy, 'utf8'), /#login=[0-9a-f]{32}/);
  assert.equal(fs.readFileSync(`${copy}.mode`, 'utf8').trim(), '600');
  assert.ok(!fs.existsSync(args), 'the file is removed afterwards');
});
