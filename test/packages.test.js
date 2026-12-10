// Project packages: rules for node_modules across projects (which manager, how to get them back, what's idle,
// what's stored more than once). Pure.
const test = require('node:test');
const assert = require('node:assert');
const K = require('../lib/packages.js');

const DAY = 86400e3, NOW = Date.UTC(2026, 11, 11);

test('knows the package manager from the lockfile, and how to get node_modules back', () => {
  assert.deepEqual(K.managerOf(['package.json', 'pnpm-lock.yaml']), { manager: 'pnpm', locks: ['pnpm-lock.yaml'], restore: 'pnpm install' });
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
