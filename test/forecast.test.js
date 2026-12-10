// Smarter step 3: how much a server will use when started, and whether memory stays out of "tight" afterwards.
const test = require('node:test');
const assert = require('node:assert');
const F = require('../lib/forecast.js');
const MB = 2 ** 20;

test('expected size: learned usual size first, then last seen, then its limit, then a typical size', () => {
  assert.deepEqual(F.expectedMb({ baseline: { p95: 1400 * MB, days: 4 }, lastSeenMb: 900, capMb: 2048, kind: 'node' }), { mb: 1400, source: 'learned' });
  assert.deepEqual(F.expectedMb({ baseline: null, lastSeenMb: 900, capMb: 2048, kind: 'node' }), { mb: 900, source: 'last' });
  assert.deepEqual(F.expectedMb({ capMb: 2048, kind: 'node' }), { mb: 2048, source: 'limit' });
  assert.equal(F.expectedMb({ kind: 'java' }).source, 'typical');
  assert.ok(F.expectedMb({ kind: 'java' }).mb > F.expectedMb({ kind: 'node' }).mb);
});

const base = { totalMb: 8192, warnFreePct: 15, criticalFreePct: 8 };
test('fits: nothing to ask', () => {
  const p = F.projectStart({ ...base, availMb: 4000, starting: [{ id: 'api', name: 'shop-api', mb: 1400 }], running: [] });
  assert.equal(p.level, 'ok'); assert.ok(p.afterPct > 30);
});

test('would be tight: names the fewest running servers to stop, biggest first', () => {
  const p = F.projectStart({ ...base, availMb: 2000, starting: [{ id: 'api', name: 'shop-api', mb: 1400 }],
    running: [{ id: 'web', name: 'shop-web', mb: 900 }, { id: 'admin', name: 'admin', mb: 700 }, { id: 'docs', name: 'docs', mb: 150 }] });
  assert.equal(p.level, 'critical'); assert.ok(p.afterPct < 8);
  assert.deepEqual(p.stopToFit.map((x) => x.id), ['web']);
  assert.equal(p.fits, true); assert.ok(p.afterStopPct >= 15);
});

test("when even stopping every other server wouldn't be enough, it says so", () => {
  const p = F.projectStart({ ...base, availMb: 500, starting: [{ id: 'api', name: 'shop-api', mb: 3000 }], running: [{ id: 'web', name: 'shop-web', mb: 400 }] });
  assert.equal(p.fits, false); assert.deepEqual(p.stopToFit.map((x) => x.id), ['web']);
});

test('a profile counts the servers it stops as freed', () => {
  const p = F.projectStart({ ...base, availMb: 1500, starting: [{ id: 'api', name: 'shop-api', mb: 1000 }], running: [{ id: 'web', name: 'shop-web', mb: 900 }], freed: [{ id: 'old', name: 'old', mb: 1200 }] });
  assert.equal(p.level, 'ok');
});

test('the text says what will happen in plain words', () => {
  const p = F.projectStart({ ...base, availMb: 2000, starting: [{ id: 'api', name: 'shop-api', mb: 1400, source: 'learned' }], running: [{ id: 'web', name: 'shop-web', mb: 900 }] });
  assert.match(p.text, /shop-api usually uses about 1\.4 GB/); assert.match(p.text, /leave about 7% free/); assert.match(p.text, /Stopping shop-web/);
});
