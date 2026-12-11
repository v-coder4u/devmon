// Deleting, moving and writing user files: symlink tricks, case tricks and settings files.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { tempDir, loadServer } = require('./helpers.js');

// caches() also looks at shared caches in the home folder: point it at a temp one
process.env.HOME = fs.realpathSync(tempDir('fs-home'));
const proj = fs.realpathSync(tempDir('fs-proj'));
process.env.DEVMON_DISK_HOME = fs.realpathSync(tempDir("fs-diskhome")); // not inside the state folder, which DevMon never removes from
const S = loadServer('file-safety', { services: [{ id: 'evil', name: 'evil', cwd: proj, port: 39999, kind: 'node', cmd: 'true' }] });
const HOME = process.env.DEVMON_DISK_HOME;
const big = (f) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, Buffer.alloc(2 * 2 ** 20, 1)); };

test('clearing a project cache never follows a symlinked folder out of the project', async () => {
  // a cloned repo can ship ".next" as a link to ../.. ; ".next/dev" is then a folder the user keeps their code in
  const victim = fs.realpathSync(tempDir('fs-victim'));
  big(path.join(victim, 'dev', 'precious.bin'));
  fs.writeFileSync(path.join(proj, 'package.json'), '{}');
  fs.symlinkSync(victim, path.join(proj, '.next'));
  S.setSnapshot({ services: [], detected: [] });
  const target = path.join(proj, '.next', 'dev');
  const listed = (await S.caches(true)).find((c) => c.path === target);
  if (listed) {
    const r = await S.clearCache(target);
    assert.equal(r.ok, false, 'refused');
  }
  assert.ok(fs.existsSync(path.join(victim, 'dev', 'precious.bin')), 'the folder behind the link is untouched');
});

test('a disk-map delete never goes through a symlinked folder inside home', async () => {
  // ~/.npm/_cacache is "delete" territory; a link inside it must not hand over ~/Documents
  big(path.join(HOME, 'Documents', 'thesis', 'draft.bin'));
  fs.mkdirSync(path.join(HOME, '.npm', '_cacache'), { recursive: true });
  fs.symlinkSync(path.join(HOME, 'Documents'), path.join(HOME, '.npm', '_cacache', 'x'));
  S.setSnapshot({ services: [], detected: [] });
  const r = await S.removeDiskItem(path.join(HOME, '.npm', '_cacache', 'x', 'thesis'), 'delete');
  assert.equal(r.ok, false, r.msg);
  assert.ok(fs.existsSync(path.join(HOME, 'Documents', 'thesis', 'draft.bin')));
});

test('cache paths are checked against top-level folders whatever their case (macOS ignores case)', () => {
  const home = '/Users/me';
  assert.ok(S.cachePathProblem('~/Documents/thesis', home));
  assert.ok(S.cachePathProblem('~/documents/thesis', home), 'lower case is the same folder on macOS');
  assert.ok(S.cachePathProblem('~/DESKTOP/work', home));
  assert.equal(S.cachePathProblem('~/documents/thesis/cache', home), null);
  assert.ok(S.diskRuleProblem({ path: '~/documents', as: 'files' }, home));
});

test('config.json is private to its owner (it can hold the Postgres password)', () => {
  fs.chmodSync(S.CONFIG_FILE, 0o644); // an older install
  S.getConfig().postgres = { password: 'pw' };
  S.saveConfig();
  assert.equal((fs.statSync(S.CONFIG_FILE).mode & 0o777).toString(8), '600');
});

test('a config.json with a typo is kept, not replaced by the defaults', () => {
  const dir = tempDir('fs-badcfg');
  const bad = '{ "services": [ { "id": "web", } ] }';
  fs.writeFileSync(path.join(dir, 'config.json'), bad);
  const r = require('child_process').spawnSync(process.execPath, ['-e', 'require(process.argv[1])', path.join(__dirname, '..', 'server.js')],
    { env: { ...process.env, DEVMON_HOME: dir }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const kept = fs.readdirSync(dir).filter((f) => f.startsWith('config.json.broken'));
  assert.equal(kept.length, 1, fs.readdirSync(dir).join(','));
  assert.equal(fs.readFileSync(path.join(dir, kept[0]), 'utf8'), bad);
});
