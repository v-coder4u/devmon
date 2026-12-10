// Smarter step 2 on the server: what each saved history point keeps, and the explanations built from them.
const test = require('node:test');
const assert = require('node:assert');
const { loadServer } = require('./helpers');

const m = loadServer('explain');
const MB = 2 ** 20, GB = 2 ** 30, MIN = 60e3, T0 = Date.UTC(2026, 11, 11, 13, 0);
const snapAt = (t, freePct, { api = 0, claude = 1500, chrome = 1200 } = {}) => ({
  t, mem: { total: 16 * GB, freePct },
  groups: [{ name: 'Claude Code', rss: claude * MB }, { name: 'Google Chrome', rss: chrome * MB }, ...(api ? [{ name: 'Java / Spring', rss: api * MB }] : [])],
  top: api ? [{ pid: 501, group: 'Java / Spring', rss: api * MB }] : [],
  services: api ? [{ id: 'api', label: 'shop-api', name: 'shop-api', running: true, rss: api * MB, pids: [501] }] : [], detected: [],
});

test('each saved point keeps the biggest apps and the running servers, with their group, in MB', () => {
  const p = m.historyExtras(snapAt(T0, 20, { api: 1400 }));
  assert.deepEqual(p.top.slice(0, 3), [['Claude Code', 1500], ['Java / Spring', 1400], ['Google Chrome', 1200]]);
  assert.deepEqual(p.srv, [['shop-api', 1400, 'Java / Spring']]);
  assert.ok(JSON.stringify(p).length < 600, 'small: names and sizes only');
});

test('the last 24 hours are explained, newest first', () => {
  const pts = [];
  for (let i = 0; i < 40; i++) pts.push({ t: T0 + i * 30e3, press: 60, ...m.historyExtras(snapAt(T0 + i * 30e3, 40)) });
  for (let i = 40; i < 80; i++) pts.push({ t: T0 + i * 30e3, press: 94, ...m.historyExtras(snapAt(T0 + i * 30e3, 6, { api: 1400, claude: 2600 })) });
  const v = m.explainView(pts, T0 + 80 * 30e3);
  assert.equal(v.episodes.length, 1);
  const e = v.episodes[0];
  assert.match(e.causes.map((c) => c.text).join(' | '), /shop-api started.*Claude Code grew|Claude Code grew.*shop-api started/);
  assert.ok(e.advice.length >= 1);
  assert.equal(m.explainView([], T0).episodes.length, 0);
});

test('a crash gets a why from the history before it', () => {
  const pts = [];
  for (let i = 0; i < 40; i++) pts.push({ t: T0 + i * 30e3, press: 60, ...m.historyExtras(snapAt(T0 + i * 30e3, 40)) });
  for (let i = 40; i < 60; i++) pts.push({ t: T0 + i * 30e3, press: 95, ...m.historyExtras(snapAt(T0 + i * 30e3, 5, { api: 1400, claude: 2600 })) });
  const w = m.whyAt(pts, T0 + 59 * 30e3);
  assert.match(w.summary, /shop-api|Claude/);
});
