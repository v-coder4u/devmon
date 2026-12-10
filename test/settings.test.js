const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const { loadServer } = require('./helpers');

const m = loadServer('settings', { postgres: { user: 'me', password: 'pg-pw-7f3k' } });
const onDisk = () => JSON.parse(fs.readFileSync(m.CONFIG_FILE, 'utf8'));

test('starts with generic defaults', () => {
  const v = m.settingsView();
  assert.deepEqual(v.services, []);
  assert.equal(v.thresholds.criticalFreePct, 12);
  assert.equal(v.checkUpdates, true);
});

test('never sends the Postgres password to the page', () => {
  const v = m.settingsView();
  assert.equal(v.postgres.hasPassword, true);
  assert.equal(JSON.stringify(v).includes('pg-pw-7f3k'), false);
});

test('rejects invalid settings without saving anything', () => {
  const before = fs.readFileSync(m.CONFIG_FILE, 'utf8');
  const bad = [
    [{ port: 80 }, /Port/],
    [{ port: 'abc' }, /Port/],
    [{ thresholds: { warnFreePct: 10, criticalFreePct: 20 } }, /lower than/],
    [{ thresholds: { warnFreePct: 150 } }, /warnFreePct/],
    [{ guardCommands: [{ pattern: '(oops', gb: 1 }] }, /valid pattern/],
    [{ guardCommands: [{ pattern: 'x', gb: 0 }] }, /between/],
    [{ services: [{ name: 'A', cwd: '~/a', cmd: 'npm run dev', port: 3000, capMb: 100 }] }, /limit/],
    [{ services: [{ name: 'A', cwd: '', cmd: 'npm run dev', port: 3000, capMb: 1024 }] }, /required/],
    [{ services: [{ name: 'Web', cwd: '~/a', cmd: 'x', port: 1, capMb: 1024 }, { name: 'web', cwd: '~/b', cmd: 'y', port: 2, capMb: 1024 }] }, /share the id/],
  ];
  for (const [body, msg] of bad) {
    const r = m.saveSettings(body);
    assert.equal(r.ok, false, JSON.stringify(body));
    assert.match(r.msg, msg);
  }
  assert.equal(fs.readFileSync(m.CONFIG_FILE, 'utf8'), before);
});

test('saves servers and profiles, dropping profile entries for servers that no longer exist', () => {
  let r = m.saveSettings({
    services: [
      { name: 'My API', cwd: '~/code/api', cmd: './mvnw spring-boot:run', port: 8080, capMb: 1024, kind: 'java' },
      { name: 'Web App', cwd: '~/code/web', cmd: 'npm run dev', port: 3000, capMb: 2048, kind: 'node' },
    ],
    profiles: [{ name: 'Everything', services: ['my-api', 'web-app', 'ghost'] }],
  });
  assert.equal(r.ok, true, r.msg);
  assert.deepEqual(onDisk().services.map((s) => s.id), ['my-api', 'web-app']);
  assert.deepEqual(onDisk().profiles, [{ id: 'everything', name: 'Everything', services: ['my-api', 'web-app'] }]);

  r = m.saveSettings({ services: [{ id: 'web-app', name: 'Web App', cwd: '~/code/web', cmd: 'npm run dev', port: 3000, capMb: 2048, kind: 'node' }] });
  assert.equal(r.ok, true, r.msg);
  assert.deepEqual(onDisk().profiles[0].services, ['web-app']);
});

test('keeps the saved password unless a new one is given or it is cleared', () => {
  m.saveSettings({ postgres: { user: 'me', db: 'app', password: '' } });
  assert.equal(onDisk().postgres.password, 'pg-pw-7f3k');
  m.saveSettings({ postgres: { user: 'me', password: 'new' } });
  assert.equal(onDisk().postgres.password, 'new');
  m.saveSettings({ postgres: { user: 'me', clearPassword: true } });
  assert.equal(onDisk().postgres.password, undefined);
  m.saveSettings({ postgres: { off: true } });
  assert.equal(onDisk().postgres, false);
});

test('saves environment variables per server, and keeps them when a request leaves them out', () => {
  const svc = { id: 'api', name: 'API', cwd: '~/api', cmd: './mvnw spring-boot:run', port: 8080, capMb: 1024, kind: 'java' };
  let r = m.saveSettings({ services: [{ ...svc, env: { SPRING_PROFILES_ACTIVE: 'local', DB_URL: 'postgres://localhost/app?x=1' } }] });
  assert.equal(r.ok, true, r.msg);
  assert.deepEqual(onDisk().services[0].env, { SPRING_PROFILES_ACTIVE: 'local', DB_URL: 'postgres://localhost/app?x=1' });
  assert.deepEqual(m.settingsView().services[0].env, onDisk().services[0].env);

  r = m.saveSettings({ services: [svc] }); // no env sent: keep it
  assert.deepEqual(onDisk().services[0].env, { SPRING_PROFILES_ACTIVE: 'local', DB_URL: 'postgres://localhost/app?x=1' });

  r = m.saveSettings({ services: [{ ...svc, env: {} }] }); // empty env sent: clear it
  assert.equal(onDisk().services[0].env, undefined);

  r = m.saveSettings({ services: [{ ...svc, env: { 'BAD NAME': 'x' } }] });
  assert.equal(r.ok, false);
  assert.match(r.msg, /not a valid environment variable name/);
});

test('every built-in cache has a plain-language explanation', () => {
  const { INFO } = require('../lib/cache-info.js');
  const src = fs.readFileSync(require('path').join(__dirname, '..', 'server.js'), 'utf8') + fs.readFileSync(require('path').join(__dirname, '..', 'lib', 'linux.js'), 'utf8');
  const lists = [...src.matchAll(/const (?:PROJECT_CACHES|HOME_CACHES) = \[([\s\S]*?)\n\];/g)].map((m) => m[1]).join('\n');
  const names = new Set([...lists.matchAll(/\['[^']+', '([^']+)'/g)].map((m) => m[1]));
  assert.ok(names.size > 40, `found ${names.size} cache names`);
  for (const n of names) {
    assert.ok(INFO[n], `no explanation for "${n}"`);
    assert.ok(INFO[n].what && INFO[n].after && ['safe', 'rebuild', 'download'].includes(INFO[n].cost), n);
  }
});

test('names a project folder with generic names after its parent', () => {
  assert.equal(m.projectLabel('/Users/me/code/omh-pwa/android'), 'omh-pwa/android');
  assert.equal(m.projectLabel('/Users/me/code/ownmyhotel-web'), 'ownmyhotel-web');
});

test('disk map rules are validated', () => {
  const bad = [
    [{ diskRules: [{ path: '~/Documents', as: 'cache' }] }, /Disk map rule/],
    [{ diskRules: [{ path: '~', as: 'files' }] }, /Disk map rule/],
    [{ diskRules: [{ path: '/etc/x', as: 'keep' }] }, /inside your home/],
    [{ diskRules: [{ path: '~/a/../b', as: 'keep' }] }, /\.\./],
    [{ diskRules: [{ path: '~/work/x', as: 'nuke' }] }, /cache, files or keep/],
    [{ diskRules: [{ path: 'node_modules', as: 'files' }] }, /Disk map rule/],
  ];
  for (const [b, re] of bad) assert.match(m.saveSettings(b).msg, re, JSON.stringify(b));
  const ok = m.saveSettings({ diskRules: [{ path: '~/work/datasets/', as: 'cache', label: 'Datasets' }, { path: '.terraform', as: 'cache' }, { path: '~/Downloads', as: 'keep' }, { path: '', as: 'keep' }] });
  assert.equal(ok.ok, true, ok.msg);
  assert.deepEqual(m.settingsView().diskRules, [{ path: '~/work/datasets', as: 'cache', label: 'Datasets' }, { path: '.terraform', as: 'cache', label: '' }, { path: '~/Downloads', as: 'keep', label: '' }]);
  assert.deepEqual(onDisk().diskRules.length, 3);
});

test('disk map name rules are checked like path rules', () => {
  for (const [path, as] of [['Documents', 'cache'], ['Library', 'cache'], ['Backup', 'cache'], ['Pictures', 'files'], ['Users', 'cache'], ['Application Support', 'cache'], ['Videos', 'files']])
    assert.match(m.saveSettings({ diskRules: [{ path, as }] }).msg, /Disk map rule/, `${path} as ${as}`);
  assert.equal(m.saveSettings({ diskRules: [{ path: '.terraform', as: 'cache' }] }).ok, true);
});
