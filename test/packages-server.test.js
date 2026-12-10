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

// ---------- final review ----------
test('review: a project edited deep inside src (or with recent git activity) is not idle', async () => {
  const a = project('code/deep-edit', { daysAgo: 400 });
  fs.mkdirSync(path.join(a, 'src/components'), { recursive: true });
  const t = (Date.now() - 400 * DAY) / 1000; fs.utimesSync(path.join(a, 'src'), t, t);
  fs.writeFileSync(path.join(a, 'src/components/x.tsx'), 'x'); // edited today; src's own mtime is old
  fs.utimesSync(path.join(a, 'src/components'), t, t); fs.utimesSync(path.join(a, 'src'), t, t);
  const b = project('code/git-only', { daysAgo: 400 });
  fs.mkdirSync(path.join(b, '.git'), { recursive: true }); fs.writeFileSync(path.join(b, '.git/index'), 'x'); fs.utimesSync(path.join(b, '.git'), t, t);
  const c = project('myapp', { daysAgo: 400 }); // directly in home: not a Downloads-style folder
  fs.mkdirSync(path.join(c, 'src'), { recursive: true }); fs.writeFileSync(path.join(c, 'src/app.ts'), 'x'); fs.utimesSync(path.join(c, 'src'), t, t);
  const v = await m.packagesView(true), idle = new Set(v.idle.map((p) => p.dir));
  for (const d of [a, b, c]) assert.ok(!idle.has(d), `${path.relative(HOME, d)} is in use`);
});

test('review: without Full Disk Access, Desktop/Documents/Downloads are skipped and said so; other disks are not walked', async (t) => {
  const { _diskHooks } = m, ask = _diskHooks.mustAsk, dev = _diskHooks.devOf;
  t.after(() => { _diskHooks.mustAsk = ask; _diskHooks.devOf = dev; });
  project('Documents/proj-a', { daysAgo: 300 });
  project('mnt/share/proj-b', { daysAgo: 300 });
  _diskHooks.mustAsk = () => true;
  _diskHooks.devOf = (p) => (p.includes(`${path.sep}mnt`) ? 99 : dev(p));
  const v = await m.packagesView(true), rel = v.projects.map((p) => path.relative(HOME, p.dir));
  assert.ok(!rel.some((r) => r.startsWith('Documents') || r.startsWith('Desktop') || r.startsWith('Downloads')), rel.join());
  assert.ok(!rel.some((r) => r.startsWith('mnt')), 'another disk mounted in home');
  assert.deepEqual(v.notMeasured.sort(), ['Desktop', 'Documents', 'Downloads']);
});

test('review: a workspace member is listed with the root restore command', async () => {
  const root = project('code/mono', { files: ['pnpm-lock.yaml', 'pnpm-workspace.yaml'], daysAgo: 300 });
  const mem = project('code/mono/packages/a', { files: [], daysAgo: 300 });
  const p = (await m.packagesView(true)).projects.find((x) => x.dir === mem);
  assert.equal(p.restore, 'pnpm install'); assert.equal(p.restoreIn, root);
});

test('review: nested node_modules and a busy repeat are refused or shared', async () => {
  const d = project('code/nest', { daysAgo: 300 });
  fs.mkdirSync(path.join(d, 'node_modules/left-pad/node_modules'), { recursive: true });
  const r = await m.removePackages(path.join(d, 'node_modules/left-pad/node_modules'));
  assert.equal(r.ok, false);
  const [x, y] = await Promise.all([m.packagesView(true), m.packagesView(true)]);
  assert.strictEqual(x, y, 'two scans at once share one walk');
});

test("review: Finder's .DS_Store files don't make a project look used", async () => {
  const d = project('code/browsed', { daysAgo: 500 });
  const t = (Date.now() - 500 * DAY) / 1000;
  fs.mkdirSync(path.join(d, 'src')); fs.writeFileSync(path.join(d, 'src/index.js'), 'x'); fs.utimesSync(path.join(d, 'src/index.js'), t, t);
  fs.writeFileSync(path.join(d, 'src/.DS_Store'), 'x'); fs.utimesSync(path.join(d, 'src'), t, t); // browsed in Finder today
  const p = (await m.packagesView(true)).projects.find((x) => x.dir === d);
  assert.ok(p.idleDays >= 490, String(p.idleDays));
});
