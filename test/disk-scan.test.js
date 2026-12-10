// Disk map on the server: scanning a (temporary) home folder, and removing things from it.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { tempDir, loadServer } = require('./helpers');

const home = fs.realpathSync(tempDir('diskhome'));
const trash = path.join(home, '.Trash');
process.env.DEVMON_DISK_HOME = home;
process.env.DEVMON_TRASH = trash;
const server = loadServer('diskscan');
server.setDiskMinBytes(0);

const MB = 2 ** 20;
// on Linux the Trash keeps files in files/ (freedesktop layout)
const trashed = (name) => path.join(trash, process.platform === 'linux' ? 'files' : '', name);
const file = (rel, bytes) => { const p = path.join(home, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, Buffer.alloc(bytes, 1)); return p; };
const find = (node, p) => (node.path === p && !node.files && !node.small ? node : node.children.map((c) => find(c, p)).find(Boolean));
// the per-user cache folder: Library/Caches on macOS, ~/.cache on Linux
const CACHE = process.platform === 'linux' ? '.cache/Foo' : 'Library/Caches/Foo';
function setup() {
  fs.rmSync(home, { recursive: true, force: true }); fs.mkdirSync(trash, { recursive: true });
  file('code/app/node_modules/lib/index.js', 2 * MB);
  file('code/app/package.json', 100);
  file('Downloads/big.zip', 3 * MB);
  file(`${CACHE}/data`, 1 * MB);
}

test('scan returns kinds and actions', async () => {
  setup();
  const v = await server.scanDisk();
  const at = (rel) => find(v.tree, path.join(home, rel));
  assert.equal(v.home, home);
  assert.deepEqual([at('code/app/node_modules').kind, at('code/app/node_modules').action], ['deps', 'delete']);
  assert.deepEqual([at('Downloads').kind, at('Downloads').action], ['docs', null]);
  assert.deepEqual([at(CACHE).kind, at(CACHE).action], ['cache', 'delete']);
  assert.equal(at('.Trash').action, 'empty-trash');
  assert.ok(v.disk.total > 0 && v.outside >= 0);
});

test('concurrent scans share one du', async () => {
  setup();
  const a = server.scanDisk(), b = server.scanDisk();
  assert.strictEqual(a, b);
  await a;
});

test('scan keeps partial du output', { skip: process.getuid?.() === 0 && 'root can read everything' }, async (t) => {
  setup();
  const locked = path.join(home, 'Private');
  fs.mkdirSync(path.join(locked, 'inner'), { recursive: true }); fs.chmodSync(locked, 0o000);
  t.after(() => fs.chmodSync(locked, 0o755));
  // watch du itself: it must really have failed for this test to mean anything
  const orig = server._diskHooks.du; let res;
  server._diskHooks.du = async (...a) => (res = await orig(...a));
  t.after(() => { server._diskHooks.du = orig; });
  server.clearDiskView();
  const v = await server.scanDisk();
  assert.equal(res.ok, false, 'du exited non-zero');
  assert.match(res.err, /Permission denied|Operation not permitted/);
  assert.ok(find(v.tree, path.join(home, 'Downloads')), 'the readable folders are still there');
  assert.ok(!find(v.tree, path.join(locked, 'inner')), 'nothing made up for the locked folder');
});

test('the drill-down scan stays inside home', async () => {
  setup();
  await assert.rejects(server.scanDisk('/etc', 2, home), /inside the place/); // drilling in never leaves the place being viewed
  const sub = await server.scanDisk(path.join(home, 'code'), 2);
  assert.ok(find(sub.tree, path.join(home, 'code/app/node_modules')));
});

test('trash moves and never overwrites', async () => {
  setup();
  fs.mkdirSync(path.dirname(trashed('x')), { recursive: true }); fs.writeFileSync(trashed('big.zip'), Buffer.alloc(10));
  await server.scanDisk();
  const r = await server.removeDiskItem(path.join(home, 'Downloads/big.zip'), 'trash');
  assert.equal(r.ok, true, r.msg);
  assert.ok(!fs.existsSync(path.join(home, 'Downloads/big.zip')));
  assert.equal(fs.statSync(trashed('big.zip')).size, 10, 'the earlier file is untouched');
  assert.equal(fs.statSync(trashed('big.zip 2')).size, 3 * MB);
});

test('delete removes a safe folder and updates the map', async () => {
  setup();
  const before = (await server.scanDisk()).tree.size;
  const r = await server.removeDiskItem(path.join(home, 'code/app/node_modules'), 'delete');
  assert.equal(r.ok, true, r.msg);
  assert.ok(!fs.existsSync(path.join(home, 'code/app/node_modules')));
  assert.ok(r.freed >= 2 * MB, `freed ${r.freed}`);
  const after = server.diskView().tree;
  assert.ok(!find(after, path.join(home, 'code/app/node_modules')), 'gone from the cached map');
  assert.ok(after.size <= before - 2 * MB, 'ancestors shrank');
});

test('remove of a missing path', async () => {
  setup();
  await server.scanDisk();
  const r = await server.removeDiskItem(path.join(home, 'Downloads/never-there.zip'), 'trash');
  assert.deepEqual([r.ok, r.msg], [true, 'Already gone.']);
});

test('remove refuses outside home and unsafe actions', async () => {
  setup();
  const r = await server.removeDiskItem('/etc/hosts', 'trash');
  assert.equal(r.ok, false);
  assert.ok(fs.existsSync('/etc/hosts'));
  const d = await server.removeDiskItem(path.join(home, 'Downloads/big.zip'), 'delete');
  assert.equal(d.ok, false); assert.match(d.msg, /Trash/);
  assert.ok(fs.existsSync(path.join(home, 'Downloads/big.zip')));
});

test('empty trash empties it', async () => {
  setup();
  fs.mkdirSync(trashed('folder'), { recursive: true }); fs.writeFileSync(trashed('old.zip'), Buffer.alloc(MB)); fs.writeFileSync(trashed('folder/x'), 'x');
  const r = await server.removeDiskItem(trash, 'empty-trash');
  assert.equal(r.ok, true, r.msg);
  assert.ok(fs.existsSync(trash));
  assert.deepEqual(fs.readdirSync(path.dirname(trashed('x'))), []);
});

test('the map shrinks correctly when folders also hold small items', async (t) => {
  setup();
  file('tiny-a', 10); file('code/tiny-b', 10); // folded into "smaller items" blocks next to the real folders
  server.setDiskMinBytes(1.5 * MB);
  t.after(() => server.setDiskMinBytes(0));
  const before = (await server.scanDisk()).tree;
  const size = (n, p) => find(n, p)?.size;
  const codeBefore = size(before, path.join(home, 'code')), rootBefore = before.size;
  const freed = size(before, path.join(home, 'code/app/node_modules')); // 2 MB, plus the folders' own blocks on Linux
  assert.ok(freed >= 2 * MB);
  await server.removeDiskItem(path.join(home, 'code/app/node_modules'), 'delete');
  const after = server.diskView().tree;
  assert.equal(after.size, rootBefore - freed, 'home shrank by what was freed');
  assert.equal(size(after, path.join(home, 'code')), codeBefore - freed, 'code shrank too');
});

test("a running server's node_modules is shown as blocked, with the reason", async (t) => {
  setup();
  server.setSnapshot({ services: [{ name: 'app', running: true, project: path.join(home, 'code/app') }], detected: [] });
  t.after(() => server.setSnapshot(null));
  const v = await server.scanDisk();
  const nm = find(v.tree, path.join(home, 'code/app/node_modules'));
  assert.equal(nm.action, 'delete');
  assert.match(nm.blocked, /Stop the dev server/);
  assert.equal(find(v.tree, path.join(home, CACHE)).blocked, null);
});

test('removing something deeper than the cached map still shrinks it', async () => {
  setup();
  file('code/app/node_modules/lib/deep/more/x.bin', 1 * MB); file('Downloads/a/b/c/d.bin', 2 * MB);
  const before = (await server.scanDisk()).tree.size;
  const r = await server.removeDiskItem(path.join(home, 'Downloads/a/b/c'), 'trash');
  assert.equal(r.ok, true);
  assert.ok(server.diskView().tree.size <= before - 2 * MB, 'home shrank by what was moved');
});

test('the safety check runs again right before acting', async (t) => {
  setup();
  await server.scanDisk();
  const nm = path.join(home, 'code/app/node_modules');
  // a dev server starts while the size is being measured
  const orig = server._diskHooks.beforeAct;
  server._diskHooks.beforeAct = () => server.setSnapshot({ services: [{ name: 'app', running: true, project: path.join(home, 'code/app') }], detected: [] });
  t.after(() => { server._diskHooks.beforeAct = orig; server.setSnapshot(null); });
  const r = await server.removeDiskItem(nm, 'delete');
  assert.equal(r.ok, false); assert.match(r.msg, /Stop the dev server/);
  assert.ok(fs.existsSync(nm));
});

test('folder scans share one du per folder and run one at a time', async () => {
  setup();
  const d = path.join(home, 'code');
  const a = server.scanDisk(d), b = server.scanDisk(d);
  assert.strictEqual(a, b);
  await a;
});

test('a scan that fails is reported, not retried forever', async (t) => {
  setup();
  const orig = server._diskHooks.du;
  server._diskHooks.du = async () => { throw new Error('du broke'); };
  t.after(() => { server._diskHooks.du = orig; });
  await server.clearDiskView();
  await assert.rejects(server.scanDisk(), /du broke/);
  assert.match(server.diskStatus().error, /du broke/);
});

test('a Trash DevMon cannot read is refused, never written blind', async (t) => {
  setup();
  const z = file('Downloads/z.zip', 1000);
  fs.chmodSync(trash, 0o000); t.after(() => fs.chmodSync(trash, 0o755));
  const r = await server.removeDiskItem(z, 'trash');
  assert.equal(r.ok, false);
  assert.match(r.msg, /^DevMon can't reach the Trash/);
  assert.ok(fs.existsSync(z));
});

const outside = fs.realpathSync(tempDir('disk-outside'));
test('places and custom folders', async () => {
  setup();
  const places = await server.diskPlaces();
  assert.deepEqual(places[0], { ...places[0], id: 'home', path: home, kind: 'home' });
  assert.ok(places.some((p) => p.kind === 'disk'), 'the whole disk');
  for (const bad of ['relative/x', path.join(home, 'a/../b'), path.join(outside, 'missing'), path.join(home, 'Downloads/big.zip')])
    await assert.rejects(server.scanDisk(bad), /folder/i, bad);
});

test('a folder outside home is view-only', async () => {
  fs.mkdirSync(path.join(outside, 'proj/node_modules/x'), { recursive: true });
  fs.writeFileSync(path.join(outside, 'proj/package.json'), '{}');
  fs.writeFileSync(path.join(outside, 'proj/node_modules/x/big'), Buffer.alloc(MB, 1));
  const v = await server.scanDisk(outside);
  assert.equal(v.root, outside); assert.equal(v.viewOnly, true);
  const all = []; const walk = (n) => { all.push(n); n.children.forEach(walk); }; walk(v.tree);
  assert.ok(all.length > 2);
  assert.ok(all.every((n) => n.action === null), 'no buttons outside home');
  // and drilling in stays inside that place
  assert.ok((await server.scanDisk(path.join(outside, 'proj'), 2, outside)).tree);
  await assert.rejects(server.scanDisk(home + '/code', 2, outside), /folder/i);
});

test('nothing outside home can be removed', async () => {
  const r = await server.removeDiskItem(path.join(outside, 'proj/node_modules'), 'delete');
  assert.equal(r.ok, false);
  assert.ok(fs.existsSync(path.join(outside, 'proj/node_modules')));
});

test('user rules change kinds, actions and descriptions in a scan', async (t) => {
  setup();
  file('work/datasets/a.bin', 2 * MB); file('Downloads/keep-me/a.bin', 1 * MB);
  assert.equal(server.saveSettings({ diskRules: [{ path: '~/work/datasets', as: 'cache', label: 'Datasets' }, { path: '~/Downloads/keep-me', as: 'keep' }] }).ok, true);
  t.after(() => server.saveSettings({ diskRules: [] }));
  server.clearDiskView();
  const v = await server.scanDisk();
  const ds = find(v.tree, path.join(home, 'work/datasets'));
  assert.deepEqual([ds.kind, ds.action], ['cache', 'delete']);
  assert.match(ds.what, /Datasets/);
  assert.equal(find(v.tree, path.join(home, 'Downloads/keep-me')).action, null);
  assert.equal((await server.removeDiskItem(path.join(home, 'Downloads/keep-me'), 'trash')).ok, false);
});

test('a place that is not home (or inside it) is view-only all the way down', () => {
  assert.equal(server.placeViewOnly(home), false);
  assert.equal(server.placeViewOnly(path.join(home, 'code')), false);
  assert.equal(server.placeViewOnly(path.dirname(home)), true, 'a place holding home');
  assert.equal(server.placeViewOnly('/'), true);
  assert.equal(server.placeViewOnly(home + '-other'), true, 'a sibling whose name starts like home');
});

test('a typed place keeps working with a trailing slash', async () => {
  const v = await server.scanDisk(outside + '/');
  assert.equal(v.root, outside);
  assert.ok((await server.scanDisk(path.join(outside, 'proj'), 2, outside + '/')).tree, 'drilling in with the slashed root');
});
