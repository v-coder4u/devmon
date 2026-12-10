// Disk map: turning `du` output into a tree, what kind each folder is, and what may be done to it.
const test = require('node:test');
const assert = require('node:assert');
const { parseDu, prune, kindOf, actionFor, removeProblem, whatOf } = require('../lib/disk-map.js');

const ctx = {
  home: '/Users/me', trash: '/Users/me/.Trash', platform: 'darwin', userRules: [],
  safe: ['/Users/me/.npm/_cacache'], projectCaches: ['.next/cache'],
  running: ['/Users/me/code/shop/web'], own: ['/Users/me/.devmon'],
  // project marker files that "exist" in this made-up home
  exists: (p) => ['code/a', 'code/shop/web', 'code/other'].some((d) => p === `/Users/me/${d}/package.json`),
};
const H = (p) => '/Users/me/' + p;

test('parseDu builds a sorted tree with a files-here remainder', () => {
  const t = parseDu('100\t/Users/me/a/x\n300\t/Users/me/a/y\n500\t/Users/me/a\n600\t/Users/me\n', '/Users/me');
  assert.equal(t.path, '/Users/me'); assert.equal(t.size, 600 * 1024);
  const a = t.children.find((c) => c.name === 'a');
  assert.equal(a.size, 500 * 1024);
  assert.deepEqual(a.children.map((c) => c.name), ['y', 'x', 'Files here']);
  const files = a.children[2];
  assert.equal(files.size, 100 * 1024); assert.equal(files.files, true); assert.equal(files.path, '/Users/me/a');
});

test('parseDu handles paths with spaces and du error lines', () => {
  const t = parseDu('du: /Users/me/Private: Operation not permitted\n40\t/Users/me/My Files\n50\t/Users/me\n', '/Users/me');
  assert.deepEqual(t.children.map((c) => c.name), ['My Files', 'Files here']);
});

test('prune folds small children', () => {
  const n = { name: 'r', path: '/r', size: 92, children: [50, 40, 1, 1].map((s, i) => ({ name: 'c' + i, path: '/r/c' + i, size: s, children: [] })) };
  const p = prune(n, 5);
  assert.equal(p.children.length, 3);
  assert.deepEqual(p.children[2], { name: '2 smaller items', path: '/r', size: 2, small: true, children: [] });
});

test('kindOf classifies', () => {
  const cases = {
    [H('.Trash/x')]: 'trash', [H('Library/Developer/Xcode/DerivedData')]: 'devtools', [H('code/a/node_modules')]: 'deps',
    [H('.npm/_cacache')]: 'cache', [H('Library/Caches/Foo')]: 'cache', [H('code/a/.next/cache')]: 'cache',
    [H('code/a/target')]: 'build', [H('Movies/x')]: 'media', [H('Downloads/x.zip')]: 'docs',
    '/Applications/X.app': 'apps', '/usr/local/lib': 'system', [H('Library/Mail')]: 'library', [H('code')]: 'other',
    [H('Library/Containers/com.docker.docker')]: 'docker', [H('Applications/Y.app')]: 'apps',
  };
  for (const [p, kind] of Object.entries(cases)) assert.equal(kindOf(p, ctx), kind, p);
});

test('actionFor matches the spec table', () => {
  const node = (p, extra) => ({ path: p, name: p.split('/').pop(), size: 1, children: [], ...extra });
  const cases = [
    [H('.npm/_cacache'), 'delete'], [H('code/a/node_modules'), 'delete'], [H('Library/Developer/Xcode/DerivedData'), 'delete'],
    [H('Downloads/x.zip'), 'trash'], [H('Downloads'), null], [H('.Trash'), 'empty-trash'], [H('.Trash/x'), null],
    [H('Library/Developer/CoreSimulator/Devices'), 'simctl'], ['/Applications/X.app', null], ['/Users/me', null],
    [H('Library/Containers/com.docker.docker'), null],
  ];
  for (const [p, want] of cases) assert.equal(actionFor(node(p), ctx), want, p);
  assert.equal(actionFor(node(H('code'), { small: true }), ctx), null, 'small');
  assert.equal(actionFor(node(H('code'), { files: true }), ctx), null, 'files here');
});

test('removeProblem refuses unsafe paths', () => {
  const refused = [
    ['', 'trash'], ['relative/x', 'trash'], ['/Users/me/a/../b', 'trash'], ['/Users/me/a/', 'trash'], ['/Users/me', 'trash'],
    ['/Users/me/Documents', 'trash'], ['/Users/other/x', 'trash'], ['/etc/hosts', 'trash'], ['/Users/me/.devmon/config.json', 'trash'],
    ['/Users/me/Downloads/x.zip', 'delete'], ['/Users/me/code/shop/web/node_modules', 'delete'], ['/Users/me/x/y', 'rm-rf'],
    ['/Users/me/Downloads', 'empty-trash'],
  ];
  for (const [p, a] of refused) assert.ok(removeProblem(p, a, ctx), `${a} ${p} should be refused`);
  assert.match(removeProblem('/Users/me/code/shop/web/node_modules', 'delete', ctx), /Stop/);
  for (const [p, a] of [['/Users/me/Downloads/x.zip', 'trash'], ['/Users/me/code/other/node_modules', 'delete'], ['/Users/me/.Trash', 'empty-trash']])
    assert.equal(removeProblem(p, a, ctx), null, `${a} ${p} should be allowed`);
});

test('removeProblem refuses a symlink that leads out of home', (t) => {
  const fs = require('fs'), os = require('os'), path = require('path');
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dm-home-')));
  const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dm-out-')));
  t.after(() => { fs.rmSync(home, { recursive: true, force: true }); fs.rmSync(outside, { recursive: true, force: true }); });
  fs.mkdirSync(path.join(home, 'Downloads'));
  fs.symlinkSync(outside, path.join(home, 'Downloads', 'link'));
  const c = { ...ctx, home, trash: path.join(home, '.Trash'), own: [] };
  assert.equal(removeProblem(path.join(home, 'Downloads', 'link'), 'trash', c), null, 'moving the link itself is fine');
  fs.symlinkSync(outside, path.join(home, 'away'));
  assert.ok(removeProblem(path.join(home, 'away', 'file'), 'trash', c), 'a path through a link out of home is refused');
});

test('real-world cases from a real scan', () => {
  assert.equal(kindOf(H('.npm/_npx'), ctx), 'cache', 'everything in ~/.npm is a download cache');
  assert.equal(actionFor({ path: H('.npm/_npx'), name: '_npx', size: 1, children: [] }, ctx), 'delete');
  assert.equal(kindOf(H('.gradle'), ctx), 'other', '~/.gradle is not a project build folder');
  assert.equal(kindOf(H('code/app/.gradle'), ctx), 'build');
  // a folder that holds the Trash or DevMon itself can never be moved to the Trash
  const c = { ...ctx, trash: H('.local/share/Trash'), own: [H('Desktop/tools/devmon')] };
  for (const p of [H('.local/share'), H('Desktop/tools')]) {
    assert.equal(actionFor({ path: p, name: 'x', size: 1, children: [] }, c), null, p);
    assert.ok(removeProblem(p, 'trash', c), p);
  }
});

test('package folders are only "safe to delete" inside a real project', () => {
  const del = (rel) => actionFor({ path: H(rel), name: rel, size: 1, children: [] }, ctx);
  assert.equal(kindOf(H('code/a/node_modules'), ctx), 'deps');
  // same names, but not a project's packages: never Delete
  for (const rel of ['Music/Pods', 'Documents/venv', 'code/b/node_modules', '.nvm/versions/node/v20.1.0/lib/node_modules',
    '.vscode/extensions/x/node_modules', 'Applications/Foo.app/Contents/Resources/app/node_modules']) {
    assert.notEqual(kindOf(H(rel), ctx), 'deps', rel);
    assert.notEqual(del(rel), 'delete', rel);
    assert.ok(removeProblem(H(rel), 'delete', ctx), rel);
  }
  const c = { ...ctx, exists: (p) => p === H('ios/Podfile') || p === H('ml/.venv/pyvenv.cfg') || p === H('Applications/Foo.app/Contents/Resources/app/package.json') };
  assert.equal(kindOf(H('ios/Pods'), c), 'deps');
  assert.equal(kindOf(H('ml/.venv'), c), 'deps');
  assert.notEqual(kindOf(H('Applications/Foo.app/Contents/Resources/app/node_modules'), c), 'deps', 'inside an app');
});

const act = (p, c = ctx) => actionFor({ path: p, name: p.split('/').pop(), size: 1, children: [] }, c);
const linux = { ...ctx, home: '/home/me', trash: '/home/me/.local/share/Trash', platform: 'linux', safe: [], own: ['/home/me/.devmon'], running: [] };
const L = (p) => '/home/me/' + p;

test('many more tools are recognised', () => {
  const cases = [ // path, kind, action
    [H('.android/avd/Pixel_8.avd'), 'devtools', 'trash'], [H('.android/avd'), 'devtools', null],
    [H('Library/Android/sdk/system-images/android-34'), 'devtools', 'trash'],
    [H('Library/Developer/Xcode/Archives/2026-01-02'), 'devtools', 'trash'],
    [H('Library/Developer/Xcode/iOS DeviceSupport'), 'devtools', 'delete'],
    [H('Library/Application Support/MobileSync/Backup/00008110-AAAA'), 'backups', 'trash'],
    [H('Library/Application Support/MobileSync/Backup'), 'backups', null],
    [H('Parallels/Windows 11.pvm'), 'backups', 'trash'], [H('VirtualBox VMs/ubuntu'), 'backups', 'trash'],
    [H('Library/Application Support/Steam/steamapps/common/Game'), 'games', null],
    [H('Library/Containers/com.apple.Safari/Data/Library/Caches'), 'cache', 'delete'],
    [H('miniconda3/pkgs'), 'cache', 'delete'], [H('.conda/pkgs'), 'cache', 'delete'],
    [H('go/pkg/mod'), 'cache', null],
    [H('Library/Caches/JetBrains/IntelliJIdea2025.1'), 'cache', 'delete'],
  ];
  for (const [p, kind, action] of cases) {
    assert.equal(kindOf(p, ctx), kind, `kind of ${p}`);
    assert.equal(act(p), action, `action for ${p}`);
  }
  assert.match(whatOf(H('go/pkg/mod'), ctx), /go clean -modcache/);
  assert.match(whatOf(H('Library/Application Support/Steam/steamapps/common/Game'), ctx), /Steam/);
});

test('rules apply per platform', () => {
  assert.equal(kindOf(L('.var/app/org.gimp.GIMP/cache'), linux), 'cache');
  assert.equal(act(L('.var/app/org.gimp.GIMP/cache'), linux), 'delete');
  assert.equal(kindOf(L('snap/firefox/common/.cache'), linux), 'cache');
  assert.equal(kindOf(L('Videos/holiday'), linux), 'media');
  assert.equal(kindOf(L('.local/share/Steam/steamapps/common/X'), linux), 'games');
  assert.equal(kindOf(L('Android/Sdk/system-images/android-34'), linux), 'devtools');
  assert.equal(kindOf(L('.local/share/Trash/files/x'), linux), 'trash');
  // a macOS-only rule never applies on Linux, and the other way round
  assert.notEqual(kindOf(L('Library/Developer/Xcode/DerivedData'), linux), 'devtools');
  assert.notEqual(kindOf(H('.var/app/x/cache'), ctx), 'cache');
});

test('protected folders never get buttons', () => {
  for (const rel of ['.ssh', '.ssh/id_ed25519', '.gnupg/private-keys-v1.d', 'Library/Keychains/login.keychain-db', '.password-store/x', '.kube/config', '.aws/credentials']) {
    assert.equal(act(H(rel)), null, rel);
    assert.ok(removeProblem(H(rel), 'trash', ctx), rel);
  }
  // not even when the user calls it a cache
  const c = { ...ctx, userRules: [{ path: H('.ssh'), as: 'cache' }] };
  assert.equal(act(H('.ssh/old'), c), null);
});

test('your own rules win over the built-in ones', () => {
  const c = { ...ctx, userRules: [
    { path: H('work/datasets'), as: 'cache', label: 'Datasets' }, { name: '.terraform', as: 'cache' },
    { path: H('Downloads/keep-me'), as: 'keep' }, { path: H('Library/Caches/Important'), as: 'keep' }, { path: H('scratch'), as: 'files' },
  ] };
  assert.deepEqual([kindOf(H('work/datasets'), c), act(H('work/datasets'), c)], ['cache', 'delete']);
  assert.deepEqual([kindOf(H('infra/prod/.terraform'), c), act(H('infra/prod/.terraform'), c)], ['cache', 'delete']);
  assert.equal(act(H('Downloads/keep-me'), c), null);
  assert.equal(act(H('Downloads/keep-me/a'), c), null, 'and everything inside');
  assert.equal(act(H('Library/Caches/Important'), c), null);
  assert.equal(act(H('scratch'), c), 'trash', 'a folder right in home, because you said so');
  assert.match(whatOf(H('work/datasets'), c), /Datasets/);
});

test('descriptions match the exact folder only', () => {
  assert.match(whatOf(H('.Trash'), ctx), /moved to the Trash/);
  assert.doesNotMatch(whatOf(H('Documents/Trash'), ctx) || '', /moved to the Trash/);
  assert.match(whatOf(H('Library/Developer/Xcode/DerivedData'), ctx), /next build/);
});

test('a folder holding one the rules leave to its app gets no button either', () => {
  for (const rel of ['Library/Application Support/MobileSync', 'Library/Application Support/Steam', 'Library/Containers/com.utmapp.UTM', '.local/share/Steam'.replace(/^/, '')])
    assert.equal(act(H(rel)), null, rel);
  assert.equal(act(L('.local/share/Steam'), linux), null);
  // but ordinary app data next to them still can go
  assert.equal(act(H('Library/Application Support/Slack')), 'trash');
});

test('a name rule only matches folders below home, never the home path itself', () => {
  for (const name of ['Users', 'me', 'home']) {
    const c = { ...ctx, userRules: [{ name, as: 'cache' }] };
    for (const rel of ['Documents', 'Pictures/2024', '.config']) assert.notEqual(act(H(rel), c), 'delete', `${name} → ${rel}`);
  }
  for (const name of ['home', 'alice']) {
    const c = { ...linux, home: '/home/alice', trash: '/home/alice/.local/share/Trash', own: [], userRules: [{ name, as: 'cache' }] };
    assert.notEqual(act('/home/alice/Documents', c), 'delete', name);
  }
});

test('user rules can never hand over top-level folders, app data roots or backups', () => {
  for (const [rule, rel, bad] of [
    [{ name: 'Documents', as: 'cache' }, 'Documents', 'delete'], [{ name: 'Library', as: 'cache' }, 'Library/Mail', 'delete'],
    [{ name: 'Mobile Documents', as: 'cache' }, 'Library/Mobile Documents', 'delete'],
    [{ name: 'Backup', as: 'cache' }, 'Library/Application Support/MobileSync/Backup/00008110-AAAA', 'delete'],
    [{ name: 'Pictures', as: 'files' }, 'Pictures', 'trash'], [{ name: 'Movies', as: 'files' }, 'Movies', 'trash'],
    [{ path: H('Library/Application Support/MobileSync/Backup'), as: 'cache' }, 'Library/Application Support/MobileSync/Backup/00008110-AAAA', 'delete'],
  ]) assert.notEqual(act(H(rel), { ...ctx, userRules: [rule] }), bad, `${JSON.stringify(rule)} → ${rel}`);
  // a sensible name rule still works
  assert.equal(act(H('infra/.terraform'), { ...ctx, userRules: [{ name: '.terraform', as: 'cache' }] }), 'delete');
});

test('Linux keyrings and cloud logins are protected', () => {
  for (const rel of ['.local/share/keyrings', '.local/share/keyrings/login.keyring', '.pki/nssdb', '.config/gcloud', '.config/gh', '.azure'])
    assert.equal(act(L(rel), linux), null, rel);
});
