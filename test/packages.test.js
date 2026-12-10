// Project packages: rules for node_modules across projects (which manager, how to get them back, what's idle,
// what's stored more than once). Pure.
const test = require('node:test');
const assert = require('node:assert');
const K = require('../lib/packages.js');

const DAY = 86400e3, NOW = Date.UTC(2026, 11, 11);

test('knows the package manager from the lockfile, and how to get node_modules back', () => {
  const pn = K.managerOf(['package.json', 'pnpm-lock.yaml']);
  assert.deepEqual([pn.manager, pn.locks, pn.restore, pn.restoreIn], ['pnpm', ['pnpm-lock.yaml'], 'pnpm install', null]);
  assert.equal(K.managerOf(['package-lock.json']).restore, 'npm ci');
  assert.equal(K.managerOf(['yarn.lock']).restore, 'yarn install');
  assert.equal(K.managerOf(['bun.lockb']).restore, 'bun install');
  assert.equal(K.managerOf(['package.json']).restore, 'npm install', 'no lockfile: versions may differ');
  assert.equal(K.managerOf(['package.json']).manager, null);
  const two = K.managerOf(['package-lock.json', 'yarn.lock']);
  assert.deepEqual(two.locks, ['package-lock.json', 'yarn.lock']);
});

test('sorts projects into idle (90+ days untouched) and in use, biggest first', () => {
  const v = K.judge([
    { dir: '/h/a', size: 800e6, lastUsed: NOW - 266 * DAY, files: ['package-lock.json'] },
    { dir: '/h/b', size: 100e6, lastUsed: NOW - 2 * DAY, files: ['package-lock.json'] },
    { dir: '/h/c', size: 500e6, lastUsed: NOW - 1890 * DAY, files: ['package-lock.json', 'yarn.lock'] },
    { dir: '/h/d', size: 300e6, lastUsed: NOW - 400 * DAY, files: [], blocked: 'Stop the dev server in ~/d first' },
  ], NOW);
  assert.deepEqual(v.idle.map((p) => p.dir), ['/h/a', '/h/c'], 'a project whose server runs is never offered as idle');
  assert.equal(v.idleSize, 1300e6);
  assert.deepEqual(v.projects.map((p) => p.dir), ['/h/a', '/h/c', '/h/d', '/h/b']);
  assert.equal(v.projects.find((p) => p.dir === '/h/c').twoLocks, true);
  assert.equal(v.projects.find((p) => p.dir === '/h/a').idleDays, 266);
  assert.equal(v.total, 1700e6);
});

test('finds package versions stored in more than one project, and what sharing would save', () => {
  const d = K.duplicates([
    { dir: '/h/a', pkgs: [['typescript@5.9.3', 23e6], ['react@19.0.0', 1e6], ['only-a@1.0.0', 5e6]] },
    { dir: '/h/b', pkgs: [['typescript@5.9.3', 23e6], ['react@19.0.0', 1e6]] },
    { dir: '/h/c', pkgs: [['typescript@5.9.3', 23e6], ['react@18.0.0', 1e6]] },
  ]);
  assert.equal(d.extra, 2 * 23e6 + 1e6, 'one copy of each is needed; the rest is extra');
  assert.deepEqual(d.top[0], { pkg: 'typescript@5.9.3', projects: 3, extra: 46e6 });
  assert.equal(d.top.length, 2);
  assert.equal(d.packages, 4, "typescript, react@19, react@18, only-a");
});

// ---------- final review ----------
const DM = require('../lib/disk-map.js');
const pathM = require('path'), fsM = require('fs'), osM = require('os');
test("review: a monorepo's root node_modules is never removed while an app inside it runs", () => {
  const home = fsM.mkdtempSync(pathM.join(osM.tmpdir(), 'devmon-mono-'));
  fsM.mkdirSync(pathM.join(home, 'mono/node_modules'), { recursive: true }); fsM.writeFileSync(pathM.join(home, 'mono/package.json'), '{}');
  const ctx = { home, trash: pathM.join(home, '.Trash'), own: [], safe: [], projectCaches: [], userRules: [], platform: 'darwin', running: [pathM.join(home, 'mono/apps/web')] };
  assert.match(DM.removeProblem(pathM.join(home, 'mono/node_modules'), 'delete', ctx) || '', /Stop the dev server/);
});

test('review: workspace members restore from the root, packageManager decides first, and the text is honest', () => {
  const ws = K.managerOf([], { workspaceRoot: '/h/mono', rootFiles: ['pnpm-lock.yaml', 'pnpm-workspace.yaml'] });
  assert.equal(ws.restore, 'pnpm install'); assert.equal(ws.restoreIn, '/h/mono');
  assert.equal(K.managerOf(['package-lock.json', 'yarn.lock'], { pkg: { packageManager: 'yarn@4.1.0' } }).manager, 'yarn');
  assert.equal(K.managerOf(['package-lock.json', 'pnpm-lock.yaml'], { pkg: { packageManager: 'npm@10.0.0' } }).restore, 'npm ci');
  assert.match(K.managerOf(['package-lock.json']).hint, /out of sync.*npm install/);
  assert.match(K.managerOf(['package-lock.json'], { nvmrc: '14' }).hint, /Node 14/);
});

test('review: an unknown age is never idle', () => {
  const v = K.judge([{ dir: '/h/x', size: 9e8, lastUsed: 0, files: [] }], NOW);
  assert.equal(v.idle.length, 0); assert.equal(v.projects[0].idleDays, null);
});

test('review: pnpm projects are not counted as duplicates (their packages are already shared)', () => {
  const d = K.duplicates([
    { dir: '/a', pnpm: true, pkgs: [['ts@5', 20e6]] }, { dir: '/b', pnpm: true, pkgs: [['ts@5', 20e6]] }, { dir: '/c', pkgs: [['ts@5', 20e6]] },
  ]);
  assert.equal(d.extra, 20e6, 'the pnpm store holds one copy; only the npm project adds another');
});
