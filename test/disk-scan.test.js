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
  const orig = server._diskHooks.du; let res; // home is measured a folder at a time now: keep the call that failed
  server._diskHooks.du = async (...a) => { const r = await orig(...a); if (!r.ok) res = r; return r; };
  t.after(() => { server._diskHooks.du = orig; });
  server.clearDiskView();
  const v = await server.scanDisk();
  assert.equal(res?.ok, false, 'du exited non-zero');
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

// ---------- faster, and one permission instead of many ----------
const H = server._diskHooks;
function spyDu() { // record what du is asked to measure, and how many run at once
  const realDu = H.du, seen = []; let now = 0, most = 0;
  H.du = async (dir, depth, t) => { seen.push(dir); now++; most = Math.max(most, now); try { return await realDu(dir, depth, t); } finally { now--; } };
  return { seen, most: () => most, restore: () => { H.du = realDu; } };
}

test('home is measured a folder at a time, a few at once, and adds up', async () => {
  setup(); file('a/x', 1 * MB); file('b/x', 1 * MB); file('c/x', 1 * MB); file('top.bin', 1 * MB);
  for (let i = 0; i < 9; i++) file(`many${i}/x`, 10 * 1024);
  const spy = spyDu();
  try {
    server.clearDiskView(); const v = await server.scanDisk();
    assert.ok(!spy.seen.includes(home), 'never one du over the whole home');
    assert.ok(spy.seen.includes(path.join(home, 'a')) && spy.seen.includes(path.join(home, 'code')));
    assert.ok(spy.most() > 1 && spy.most() <= 6, `at most 6 at once, saw ${spy.most()}`);
    assert.ok(v.tree.children.some((c) => c.files && c.size >= 1 * MB), 'files right in home count too, as their own block');
    assert.ok(find(v.tree, path.join(home, 'code/app/node_modules')));
  } finally { spy.restore(); }
});

test("without Full Disk Access, folders macOS protects are skipped and listed, so it doesn't ask again and again", async () => {
  setup(); file('Desktop/notes.txt', 1 * MB); file('Library/Containers/com.app.x/Data/f', 1 * MB); file('Library/Mobile Documents/f', 1 * MB);
  const spy = spyDu(), mustAsk = H.mustAsk; H.mustAsk = () => true;
  try {
    server.clearDiskView(); const v = await server.scanDisk();
    // Library is split into its folders only on macOS (Linux has no Library, and no such prompts)
    const mac = process.platform !== 'linux';
    for (const p of ['Desktop', 'Downloads', ...(mac ? ['Library/Containers', 'Library/Mobile Documents'] : [])]) assert.ok(!spy.seen.some((d) => d === path.join(home, p) || d.startsWith(path.join(home, p) + '/')), `never asks about ${p}`);
    assert.ok(v.notMeasured.includes('Desktop') && v.notMeasured.includes('Downloads') && (!mac || v.notMeasured.includes('Library/Containers')));
    assert.ok(!find(v.tree, path.join(home, 'Desktop')));
    assert.ok(find(v.tree, path.join(home, 'code/app/node_modules')), 'everything else is measured');
    assert.ok(find(v.tree, path.join(home, CACHE)) || process.platform === 'linux', 'Library/Caches still counts');
  } finally { spy.restore(); H.mustAsk = mustAsk; }
  server.clearDiskView(); const all = await server.scanDisk();
  assert.ok(find(all.tree, path.join(home, 'Desktop')) && !(all.notMeasured || []).length, 'with access, everything');
});

test('the last map shows at once after a restart, marked old, and refreshes itself', async () => {
  setup();
  server.clearDiskView(); await server.scanDisk();
  server.forgetDiskScan(); // as if DevMon had just restarted
  assert.equal(server.loadDiskCache(), true);
  const spy = spyDu();
  try {
    const first = server.diskHomeState();
    assert.equal(first.cached, true); assert.ok(first.tree && first.scannedAt);
    assert.equal(first.refreshing, true, 'a fresh scan started');
    await server.scanDisk();
    assert.ok(spy.seen.length > 0);
    const after = server.diskHomeState();
    assert.ok(!after.cached, 'the fresh map replaces it');
  } finally { spy.restore(); }
});

test('Full Disk Access status says what to add, and only for the real home on macOS', () => {
  const s = server.diskAccess();
  assert.equal(typeof s.needed, 'boolean');
  assert.ok(s.node && path.isAbsolute(s.node));
  if (s.needed) assert.match(s.settingsUrl, /^x-apple\.systempreferences:.*Privacy_AllFiles/);
});

// ---------- final review of #13 ----------
test('review: files right in home and in Library get a "Files here" block, and blocks are largest first', async () => {
  setup(); file('a/x', 1 * MB); file('b/x', 3 * MB); file('top.bin', 8 * MB); file('Library/loose.bin', 6 * MB); file('Library/Small/x', 1 * MB);
  server.clearDiskView(); const v = await server.scanDisk();
  const here = v.tree.children.find((c) => c.files);
  assert.ok(here && here.size >= 8 * MB, 'the 8 MB file in home is on the map');
  const sizes = v.tree.children.map((c) => c.size);
  assert.deepEqual(sizes, [...sizes].sort((x, y) => y - x), 'top level sorted');
  const lib = find(v.tree, path.join(home, 'Library'));
  if (lib && process.platform !== 'linux') {
    assert.ok(lib.children.some((c) => c.files && c.size >= 6 * MB), 'the file in Library too');
    const ls = lib.children.map((c) => c.size); assert.deepEqual(ls, [...ls].sort((x, y) => y - x));
  }
});

test('review: a folder on another disk (a mount point inside home) is left out, as before', async () => {
  setup(); file('mnt-data/big', 2 * MB);
  const spy = spyDu(), devOf = H.devOf; const homeDev = devOf(home);
  H.devOf = (p) => (p === path.join(home, 'mnt-data') ? homeDev + 1 : devOf(p));
  try {
    server.clearDiskView(); await server.scanDisk();
    assert.ok(!spy.seen.includes(path.join(home, 'mnt-data')));
  } finally { spy.restore(); H.devOf = devOf; }
});

test('review: Pictures and Music are measured even without Full Disk Access (only their libraries are protected, and those refuse quietly)', async () => {
  setup(); file('Pictures/shot.png', 1 * MB); file('Music/song.mp3', 1 * MB);
  const spy = spyDu(), mustAsk = H.mustAsk; H.mustAsk = () => true;
  try {
    server.clearDiskView(); const v = await server.scanDisk();
    assert.ok(spy.seen.includes(path.join(home, 'Pictures')) && spy.seen.includes(path.join(home, 'Music')));
    assert.ok(!v.notMeasured.includes('Pictures'));
  } finally { spy.restore(); H.mustAsk = mustAsk; }
});

test('review: a removal is kept in the saved map, also when it happened during a re-scan', async () => {
  setup();
  server.clearDiskView(); await server.scanDisk();
  const nm = path.join(home, 'code/app/node_modules');
  assert.equal((await server.removeDiskItem(nm, 'delete')).ok, true);
  server.forgetDiskScan(); server.loadDiskCache();
  assert.ok(!find(server.diskHomeState().tree, nm), 'the saved map no longer has it');
  await server.scanDisk();
  // removed while a scan that already measured it is still running
  file('code/app/node_modules/lib/index.js', 2 * MB);
  const realDu = H.du; let release; const gate = new Promise((r) => (release = r));
  H.du = async (...a) => { const r = await realDu(...a); await gate; return r; };
  try {
    const scan = server.scanDisk();
    await new Promise((r) => setTimeout(r, 200)); // du has measured node_modules by now
    fs.rmSync(nm, { recursive: true }); await server.removeDiskItem(nm, 'delete'); // the page's view: gone
    release(); const v = await scan;
    assert.ok(!find(v.tree, nm), 'the fresh map does not bring it back');
  } finally { H.du = realDu; }
});

test('review: a saved map of the wrong shape is ignored', () => {
  fs.writeFileSync(path.join(process.env.DEVMON_HOME, 'disk-home.json'), JSON.stringify({ home, tree: { name: 'x' } }));
  server.forgetDiskScan();
  assert.equal(server.loadDiskCache(), false);
});

test('review: the access advice depends on how DevMon was started', () => {
  const by = H.launchedBy;
  try {
    H.launchedBy = () => ({ launchd: true, app: null });
    assert.equal(server.diskAccess().addTo, 'node');
    H.launchedBy = () => ({ launchd: false, app: 'Terminal' });
    const s = server.diskAccess();
    assert.equal(s.addTo, 'app'); assert.equal(s.app, 'Terminal');
    assert.ok('granted' in s);
  } finally { H.launchedBy = by; }
});

// ---------- leftovers ----------
test('leftover: folders the system refused are listed, not silently counted as empty', { skip: process.getuid?.() === 0 && 'root can read everything' }, async (t) => {
  setup();
  const locked = path.join(home, 'Private'); fs.mkdirSync(path.join(locked, 'inner'), { recursive: true }); fs.chmodSync(locked, 0o000);
  t.after(() => fs.chmodSync(locked, 0o755));
  server.clearDiskView(); const v = await server.scanDisk();
  assert.ok((v.refused || []).includes('Private'), JSON.stringify(v.refused));
});

test('leftover: the Full Disk Access check can tell granted, refused and unknown apart', { skip: process.getuid?.() === 0 && 'root can read everything' }, (t) => {
  const tcc = H.tccPaths, dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'tcc-'));
  const ok = path.join(dir, 'ok.db'), no = path.join(dir, 'no.db'); fs.writeFileSync(ok, 'x'); fs.writeFileSync(no, 'x'); fs.chmodSync(no, 0o000);
  t.after(() => { H.tccPaths = tcc; fs.chmodSync(no, 0o644); });
  const fda = () => server.diskAccess().granted;
  if (process.platform === 'linux') return; // always granted there
  H.tccPaths = () => [ok]; assert.equal(fda(), true);
  H.tccPaths = () => [no]; assert.equal(fda(), false);
  H.tccPaths = () => [path.join(dir, 'missing.db')]; assert.equal(fda(), null);
});
