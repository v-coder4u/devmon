// Smarter step 1: what's normal for each server, and what to suggest from it. Pure rules, made-up days.
const test = require('node:test');
const assert = require('node:assert');
const P = require('../lib/patterns.js');

const MB = 2 ** 20, GB = 2 ** 30, DAY = 86400e3;
const T0 = Date.UTC(2026, 11, 1, 9, 0); // a Tuesday, 09:00 UTC
// n days of a server running from 9 to 18 at about `mb` MB (with a little spread), every 5 minutes
function days(store, key, n, mb, { spread = 0.1, with: others = [], start = T0 } = {}) {
  for (let d = 0; d < n; d++) for (let m = 0; m < 9 * 60; m += 5) {
    const t = start + d * DAY + m * 60e3, f = 1 + spread * Math.sin(m / 17);
    P.record(store, [{ key, rss: mb * f * MB }, ...others.map((k) => ({ key: k, rss: 300 * MB }))], t);
  }
  return store;
}

test('records what runs, and forgets days older than two weeks', () => {
  const s = P.empty();
  days(s, 'svc:web', 16, 1000);
  const b = P.baseline(s, 'svc:web', T0 + 15 * DAY); // asked on the last day recorded
  assert.equal(b.days, 14);
  assert.ok(b.p50 > 900 * MB && b.p50 < 1100 * MB, `p50 ${b.p50 / MB}`);
  assert.ok(b.p95 >= b.p50 && b.max >= b.p95);
  assert.deepEqual(Object.keys(s.days).length, 14);
});

test('unusual only with enough days, and only well above normal', () => {
  const s = days(P.empty(), 'svc:web', 2, 1000);
  assert.equal(P.unusual(P.baseline(s, 'svc:web', T0 + 2 * DAY), 3000 * MB), null, 'two days is too few');
  days(s, 'svc:web', 5, 1000);
  const b = P.baseline(s, 'svc:web', T0 + 5 * DAY);
  assert.equal(P.unusual(b, 1300 * MB), null, 'a bit above is normal');
  const u = P.unusual(b, 2600 * MB);
  assert.ok(u && u.normal <= 1200 * MB);
});

test('suggests a limit from real use, rounded, within what this Mac has', () => {
  const s = days(P.empty(), 'svc:web', 5, 1000);
  const b = P.baseline(s, 'svc:web', T0 + 5 * DAY);
  const sug = P.suggestLimit(b, { capMb: 4096, kind: 'node', totalRam: 16 * GB });
  assert.equal(sug.mb % 256, 0); assert.ok(sug.mb >= 1280 && sug.mb <= 1536, String(sug.mb));
  assert.match(sug.why, /14 days|5 days/);
  assert.equal(P.suggestLimit(b, { capMb: sug.mb, kind: 'node', totalRam: 16 * GB }), null, 'already right: nothing to suggest');
  assert.equal(P.suggestLimit(b, { capMb: sug.mb + 128, kind: 'node', totalRam: 16 * GB }), null, 'close enough');
  const java = P.suggestLimit(P.baseline(days(P.empty(), 'svc:api', 4, 200), 'svc:api', T0 + 4 * DAY), { capMb: 4096, kind: 'java', totalRam: 16 * GB });
  assert.equal(java.mb, 768, 'Java has a floor');
  const big = P.suggestLimit(P.baseline(days(P.empty(), 'svc:x', 4, 7000), 'svc:x', T0 + 4 * DAY), { capMb: 2048, kind: 'node', totalRam: 8 * GB });
  assert.equal(big.mb, 4096, 'never more than half of this Mac'); assert.match(big.why, /half of this Mac/);
});

test('servers you run together share what this Mac has, but never below what they normally use', () => {
  const s = P.empty();
  days(s, 'svc:a', 4, 3000, { with: [] }); days(s, 'svc:b', 4, 3000, { with: [] });
  for (let d = 0; d < 4; d++) for (let m = 0; m < 120; m += 5) P.record(s, [{ key: 'svc:a', rss: 3000 * MB }, { key: 'svc:b', rss: 3000 * MB }], T0 + d * DAY + m * 60e3);
  const now = T0 + 4 * DAY;
  const out = P.suggestLimits(s, [{ key: 'svc:a', id: 'a', capMb: 1024, kind: 'node' }, { key: 'svc:b', id: 'b', capMb: 1024, kind: 'node' }], { totalRam: 8 * GB, now });
  for (const x of out) assert.ok(x.mb >= 3300, `${x.id}: ${x.mb} MB would be below what it normally uses`);
  assert.ok(out.every((x) => /don't all fit|together/.test(x.why)));
  assert.ok(out.every((x) => /don't all fit/.test(x.why)), 'says plainly that they do not fit together');
  // when they do fit, they are scaled to share 60%
  const s2 = P.empty();
  for (let d = 0; d < 4; d++) for (let m = 0; m < 120; m += 5) P.record(s2, [{ key: 'svc:a', rss: 1500 * MB }, { key: 'svc:b', rss: 1500 * MB }], T0 + d * DAY + m * 60e3);
  const fit = P.suggestLimits(s2, [{ key: 'svc:a', id: 'a', capMb: 8192, kind: 'node' }, { key: 'svc:b', id: 'b', capMb: 8192, kind: 'node' }], { totalRam: 8 * GB, now });
  assert.ok(fit.reduce((a, x) => a + x.mb, 0) * MB <= 0.6 * 8 * GB + 256 * MB);
});

test('suggests a profile for saved servers you keep running together', () => {
  const s = P.empty();
  days(s, 'svc:api', 4, 800, { with: ['svc:web'] });
  const sug = P.suggestProfiles(s, [{ key: 'svc:api', id: 'api' }, { key: 'svc:web', id: 'web' }, { key: 'svc:admin', id: 'admin' }], [], T0 + 4 * DAY);
  assert.deepEqual(sug.map((x) => x.services.sort()), [['api', 'web']]);
  assert.match(sug[0].why, /4 days/);
  assert.deepEqual(P.suggestProfiles(s, [{ key: 'svc:api', id: 'api' }, { key: 'svc:web', id: 'web' }], [{ name: 'X', services: ['web', 'api'] }], T0 + 4 * DAY), [], 'already a profile');
  const two = days(P.empty(), 'svc:api', 2, 800, { with: ['svc:web'] });
  assert.deepEqual(P.suggestProfiles(two, [{ key: 'svc:api', id: 'api' }, { key: 'svc:web', id: 'web' }], [], T0 + 2 * DAY), [], 'two days is too few');
});

test('the store stays small: whole MB, a capped list per day', () => {
  const s = days(P.empty(), 'svc:web', 14, 1000);
  assert.ok(JSON.stringify(s).length < 200 * 1024, `${JSON.stringify(s).length} bytes`);
});

// ---------- final review ----------
test('review: only servers that all ran with each other count as run together', () => {
  const s = P.empty();
  days(s, 'svc:a', 4, 500, { with: ['svc:b'] });
  days(s, 'svc:c', 4, 500, { with: ['svc:b'], start: T0 + 10 * 3600e3 }); // b with c in the evening; a and c never at once
  const sv = [{ key: 'svc:a', id: 'a' }, { key: 'svc:b', id: 'b' }, { key: 'svc:c', id: 'c' }];
  const sug = P.suggestProfiles(s, sv, [], T0 + 4 * DAY).map((x) => x.services.join('+')).sort();
  assert.deepEqual(sug, ['a+b', 'b+c']);
});

test('review: a clock that jumps ahead does not wipe what was learned', () => {
  const s = days(P.empty(), 'svc:web', 4, 1000);
  P.record(s, [{ key: 'svc:web', rss: 1000 * MB }], T0 + 400 * DAY); // a wrong clock, a year ahead
  P.record(s, [{ key: 'svc:web', rss: 1000 * MB }], T0 + 4 * DAY);  // back to normal
  assert.equal(P.baseline(s, 'svc:web', T0 + 4 * DAY).days, 5);
});

test('review: a malformed store is cleaned, not fatal', () => {
  const s = P.clean({ v: 1, days: { '2026-12-10': {}, '2026-12-11': { keys: { 'svc:x': { rss: null } } }, bad: 3 } });
  assert.deepEqual(Object.keys(s.days), []);
  assert.equal(P.baseline(s, 'svc:x', T0), null);
  assert.deepEqual(P.clean(null), P.empty());
});
