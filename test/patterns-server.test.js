// Smarter step 1 on the server: recording running servers, suggestions from them, and applying one only when asked.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { loadServer } = require('./helpers');

const MB = 2 ** 20, GB = 2 ** 30, DAY = 86400e3;
const svc = (id, capMb, kind = 'node') => ({ id, name: id, cwd: `/code/${id}`, cmd: 'npm run dev', port: 3000, capMb, kind });
const m = loadServer('patterns', { services: [svc('web', 4096), svc('api', 2048, 'java')], profiles: [{ id: 'none', name: 'Stop all', services: [] }] });
const T0 = Date.UTC(2026, 11, 1, 9, 0);
const snapAt = (web, api, extra = {}) => ({ mem: { total: 16 * GB }, services: [{ id: 'web', label: 'web', running: true, rss: web * MB, capMb: 4096, kind: 'node' },
  { id: 'api', label: 'api', running: api > 0, rss: api * MB, capMb: 2048, kind: 'java' }], detected: [], ...extra });
function learn(daysN, web = 1000, api = 900) { for (let d = 0; d < daysN; d++) for (let min = 0; min < 8 * 60; min += 5) m.recordPatterns(snapAt(web, api), T0 + d * DAY + min * 60e3); }

test('learns each saved server, suggests from it, and keeps it on disk', () => {
  m.resetPatterns();
  learn(4);
  const v = m.patternsView(snapAt(1000, 900), T0 + 3 * DAY + 9 * 3600e3);
  assert.equal(v.days, 4);
  const web = v.limits.find((x) => x.id === 'web');
  assert.ok(web && web.mb < 4096 && web.mb >= 1024, JSON.stringify(web));
  assert.deepEqual(v.profiles.map((p) => p.services), [['api', 'web']]);
  assert.ok(fs.existsSync(path.join(process.env.DEVMON_HOME, 'data', 'baselines.json')), 'saved');
});

test('says when a server is unusual for you, only after a few days', () => {
  m.resetPatterns();
  learn(2);
  assert.deepEqual(m.patternsView(snapAt(3500, 900), T0 + 2 * DAY).unusual, [], 'two days is too few');
  learn(4);
  const u = m.patternsView(snapAt(3500, 900), T0 + 4 * DAY).unusual;
  assert.equal(u.length, 1); assert.equal(u[0].id, 'web'); assert.ok(u[0].normal < 1500 * MB);
});

test('nothing changes until you apply it, and only a sensible limit is accepted', () => {
  m.resetPatterns();
  assert.equal(m.getConfig().services.find((s) => s.id === 'web').capMb, 4096);
  for (const bad of [100, 99999, 'x', null]) assert.equal(m.applyLimit('web', bad).ok, false, String(bad));
  assert.equal(m.applyLimit('nope', 1024).ok, false);
  const r = m.applyLimit('web', 1536);
  assert.equal(r.ok, true, r.msg); assert.match(r.msg, /next start/);
  assert.equal(m.getConfig().services.find((s) => s.id === 'web').capMb, 1536);
  const saved = JSON.parse(fs.readFileSync(path.join(process.env.DEVMON_HOME, 'config.json'), 'utf8'));
  assert.equal(saved.services.find((s) => s.id === 'web').capMb, 1536);
});

test('a suggested profile is saved only when asked, once', () => {
  const r = m.saveProfile(['web', 'api'], 'Web and API');
  assert.equal(r.ok, true, r.msg);
  assert.ok(m.getConfig().profiles.some((p) => p.name === 'Web and API' && p.services.sort().join() === 'api,web'));
  assert.equal(m.saveProfile(['api', 'web'], 'Again').ok, false, 'the same set twice');
  assert.equal(m.saveProfile(['web', 'ghost'], 'X').ok, false, 'unknown server');
});

test('the stats carry a short summary for the page', () => {
  m.resetPatterns(); learn(4);
  const s = m.patternsSummary(snapAt(3500, 900), T0 + 4 * DAY);
  assert.equal(s.days, 4); assert.equal(s.unusual.length, 1); assert.ok(s.suggestions >= 1);
});

// ---------- final review ----------
test('review: a damaged baselines file never breaks the 5-second sample', () => {
  fs.mkdirSync(path.join(process.env.DEVMON_HOME, 'data'), { recursive: true });
  fs.writeFileSync(path.join(process.env.DEVMON_HOME, 'data', 'baselines.json'), JSON.stringify({ days: { '2026-12-10': {}, x: { keys: { 'svc:web': { rss: 5 } } } } }));
  m.reloadPatterns();
  assert.doesNotThrow(() => m.safePatterns(snapAt(1000, 900), T0));
  assert.equal(m.patternsView(snapAt(1000, 900), T0).days, 1, 'the damaged days are dropped; the new point counts');
  const kept = JSON.parse(fs.readFileSync(path.join(process.env.DEVMON_HOME, 'data', 'baselines.json'), 'utf8'));
  assert.ok(!kept.days.x, 'nothing malformed written back');
  assert.ok(Object.values(kept.days).every((d) => d.keys && Object.values(d.keys).every((k) => Array.isArray(k.rss))));
});

test('review: a restart does not add an extra point (the last time is kept in the file)', () => {
  m.resetPatterns();
  m.recordPatterns(snapAt(1000, 900), T0);
  m.reloadPatterns(); // as after a restart
  m.recordPatterns(snapAt(1000, 900), T0 + 60e3);
  const store = JSON.parse(fs.readFileSync(path.join(process.env.DEVMON_HOME, 'data', 'baselines.json'), 'utf8'));
  const day = Object.values(store.days)[0];
  assert.equal(day.keys['svc:web'].rss.length, 1);
});
