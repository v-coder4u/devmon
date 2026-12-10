// Project packages on the server: finding projects with node_modules in the home folder (a temp one here),
// and removing one through the disk map's own checks.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { loadServer, tempDir } = require('./helpers');

// a home of its own: the default one sits inside DevMon's state folder, which the disk checks rightly never touch
process.env.DEVMON_DISK_HOME = tempDir('packages-home');
const m = loadServer('packages');
const HOME = process.env.DEVMON_DISK_HOME, DAY = 86400e3;
function project(rel, { files = ['package-lock.json'], daysAgo = 1, pkgs = { 'left-pad': '1.3.0' } } = {}) {
  const dir = path.join(HOME, rel);
  fs.mkdirSync(path.join(dir, 'node_modules'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), '{}');
  for (const f of files) fs.writeFileSync(path.join(dir, f), 'x');
  for (const [n, v] of Object.entries(pkgs)) {
    const p = path.join(dir, 'node_modules', n); fs.mkdirSync(p, { recursive: true });
    fs.writeFileSync(path.join(p, 'package.json'), JSON.stringify({ name: n, version: v }));
    fs.writeFileSync(path.join(p, 'index.js'), 'x'.repeat(300000));
  }
  const t = (Date.now() - daysAgo * DAY) / 1000;
  for (const f of fs.readdirSync(dir)) fs.utimesSync(path.join(dir, f), t, t);
  return dir;
}

test('finds each project with node_modules, how long since it was touched, and skips what is not a project', async () => {
  project('Desktop/old-site', { daysAgo: 300 });
  project('Desktop/work/app', { daysAgo: 2, files: ['pnpm-lock.yaml'] });
  project('Downloads/portfolio', { daysAgo: 1900, files: ['package-lock.json', 'yarn.lock'] });
  fs.mkdirSync(path.join(HOME, 'Library/Application Support/Code/node_modules/x'), { recursive: true }); // an app's, not yours
  fs.mkdirSync(path.join(HOME, '.nvm/versions/node/v20/lib/node_modules/npm'), { recursive: true });
  fs.mkdirSync(path.join(HOME, 'Desktop/loose/node_modules'), { recursive: true }); // no package.json next to it
  const v = await m.packagesView(true);
  const rel = (p) => path.relative(HOME, p.dir);
  assert.deepEqual(v.projects.map(rel).sort(), ['Desktop/old-site', 'Desktop/work/app', 'Downloads/portfolio']);
  assert.deepEqual(v.idle.map(rel).sort(), ['Desktop/old-site', 'Downloads/portfolio']);
  const app = v.projects.find((p) => rel(p) === 'Desktop/work/app');
  assert.equal(app.restore, 'pnpm install'); assert.ok(app.size > 200000);
  assert.ok(v.projects.find((p) => rel(p) === 'Downloads/portfolio').twoLocks);
});

test('a node_modules is removed through the disk checks, and the list updates', async () => {
  const dir = project('Desktop/gone-soon', { daysAgo: 200 });
  await m.packagesView(true);
  const r = await m.removePackages(path.join(dir, 'node_modules'));
  assert.equal(r.ok, true, r.msg);
  assert.ok(!fs.existsSync(path.join(dir, 'node_modules'))); assert.ok(fs.existsSync(path.join(dir, 'package.json')), 'the project itself stays');
  assert.ok(!(await m.packagesView()).projects.some((p) => p.dir === dir));
  const no = await m.removePackages(path.join(HOME, 'Desktop/old-site'));
  assert.equal(no.ok, false, 'only a node_modules folder');
  const no2 = await m.removePackages(path.join(HOME, 'Library/Application Support/Code/node_modules'));
  assert.equal(no2.ok, false, "never an app's own");
});

test('duplicates are only counted when asked', async () => {
  project('Desktop/d1', { pkgs: { typescript: '5.9.3', a: '1.0.0' } });
  project('Desktop/d2', { pkgs: { typescript: '5.9.3' } });
  const d = await m.packageDuplicates();
  const ts = d.top.find((x) => x.pkg === 'typescript@5.9.3');
  assert.equal(ts.projects, 2); assert.ok(ts.extra > 200000);
  assert.ok(d.extra >= ts.extra);
});

test('a stray package.json in ~/Downloads is judged by its own files, not by new downloads', async () => {
  const dir = path.join(HOME, 'Downloads');
  project('Downloads', { daysAgo: 1800 });
  fs.writeFileSync(path.join(dir, 'new-download.pdf'), 'x'); // downloaded today
  const p = (await m.packagesView(true)).projects.find((x) => x.dir === dir);
  assert.ok(p.idleDays >= 1700, String(p.idleDays));
});
