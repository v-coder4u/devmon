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
function setup() {
  fs.rmSync(home, { recursive: true, force: true }); fs.mkdirSync(trash, { recursive: true });
  file('code/app/node_modules/lib/index.js', 2 * MB);
  file('code/app/package.json', 100);
  file('Downloads/big.zip', 3 * MB);
  file('Library/Caches/Foo/data', 1 * MB);
}

test('scan returns kinds and actions', async () => {
  setup();
  const v = await server.scanDisk();
  const at = (rel) => find(v.tree, path.join(home, rel));
  assert.equal(v.home, home);
  assert.deepEqual([at('code/app/node_modules').kind, at('code/app/node_modules').action], ['deps', 'delete']);
  assert.deepEqual([at('Downloads').kind, at('Downloads').action], ['docs', null]);
  assert.deepEqual([at('Library/Caches/Foo').kind, at('Library/Caches/Foo').action], ['cache', 'delete']);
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
  const v = await server.scanDisk();
  assert.ok(find(v.tree, path.join(home, 'Downloads')), 'the readable folders are still there');
});

test('the drill-down scan stays inside home', async () => {
  setup();
  await assert.rejects(server.scanDisk('/etc', 2), /home/);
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
  await server.removeDiskItem(path.join(home, 'code/app/node_modules'), 'delete');
  const after = server.diskView().tree;
  assert.equal(after.size, rootBefore - 2 * MB, 'home shrank by what was freed');
  assert.equal(size(after, path.join(home, 'code')), codeBefore - 2 * MB, 'code shrank too');
});

test("a running server's node_modules is shown as blocked, with the reason", async (t) => {
  setup();
  server.setSnapshot({ services: [{ name: 'app', running: true, project: path.join(home, 'code/app') }], detected: [] });
  t.after(() => server.setSnapshot(null));
  const v = await server.scanDisk();
  const nm = find(v.tree, path.join(home, 'code/app/node_modules'));
  assert.equal(nm.action, 'delete');
  assert.match(nm.blocked, /Stop the dev server/);
  assert.equal(find(v.tree, path.join(home, 'Library/Caches/Foo')).blocked, null);
});
