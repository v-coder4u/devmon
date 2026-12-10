// Smarter step 2: finding the moments memory got tight, and explaining them from what grew or started.
const test = require('node:test');
const assert = require('node:assert');
const E = require('../lib/explain.js');

const MIN = 60e3, T0 = Date.UTC(2026, 11, 11, 13, 0);
// a point every 30 s: free %, apps by memory (MB), running servers (MB)
// servers: name → [MB, the app group it counts in], so a starting server isn't also counted as its group growing
// a server is stored as [key, name, MB, the group most of its memory is in]
const pt = (m, free, top, srv = {}) => ({ t: T0 + m * MIN, press: 100 - free, top: Object.entries(top), srv: Object.entries(srv).map(([n, [mb, g]]) => [`svc:${n}`, n, mb, g]) });
function day() {
  const pts = [];
  for (let m = 0; m < 20; m += 0.5) pts.push(pt(m, 40, { 'Claude Code': 1500, Chrome: 1200, 'Java / Spring': 0 }, {}));                 // calm
  for (let m = 20; m < 25; m += 0.5) pts.push(pt(m, 25, { 'Claude Code': 1600, Chrome: 1200, 'Java / Spring': 1400 }, { 'shop-api': [1400, 'Java / Spring'] })); // api starts
  for (let m = 25; m < 45; m += 0.5) pts.push(pt(m, 8 - (m - 25) / 10, { 'Claude Code': 2500, Chrome: 2300, 'Java / Spring': 1400, 'Next.js': 1100 }, { 'shop-api': [1400, 'Java / Spring'], admin: [1100, 'Next.js'] }));
  for (let m = 45; m < 70; m += 0.5) pts.push(pt(m, 35, { 'Claude Code': 1500, Chrome: 1300 }, {}));                                       // recovered
  return pts;
}

test('finds each stretch when memory was tight, with its worst moment', () => {
  const eps = E.episodes(day(), { warnFreePct: 15 });
  assert.equal(eps.length, 1);
  const e = eps[0];
  assert.equal(e.from, T0 + 25 * MIN); assert.equal(e.to, T0 + 44.5 * MIN);
  assert.ok(e.minFree < 7 && e.minFree >= 6, String(e.minFree));
  assert.deepEqual(E.episodes(day().map((p) => ({ ...p, press: 50 })), { warnFreePct: 15 }), [], 'never tight: nothing');
  // a single dip of one point is noise, not an episode
  const blip = day().map((p) => ({ ...p, press: 50 })); blip[30].press = 95;
  assert.deepEqual(E.episodes(blip, { warnFreePct: 15 }), []);
});

test('explains it from what started and what grew, biggest first', () => {
  const pts = day(), e = E.episodes(pts, { warnFreePct: 15 })[0];
  const x = E.explain(pts, e, {});
  const t = x.causes.map((c) => c.text).join(' | ');
  assert.match(x.causes[0].text, /shop-api|admin|Claude|Chrome/);
  assert.match(t, /shop-api started/); assert.match(t, /admin started/);
  assert.match(t, /Claude Code grew/); assert.match(t, /Chrome grew/);
  assert.ok(x.causes.every((c, i) => i === 0 || x.causes[i - 1].mb >= c.mb), 'biggest first');
  assert.ok(x.causes.length <= 4);
  const a = x.advice.join(' | ');
  assert.match(a, /profile/i); assert.match(a, /\/compact/); assert.match(a, /tabs/);
});

test("uses what's normal for a server when it knows", () => {
  const pts = day(), e = E.episodes(pts, { warnFreePct: 15 })[0];
  const x = E.explain(pts, e, { baseline: (k) => (k === 'svc:admin' ? { p95: 350 * 2 ** 20, days: 5 } : null) });
  const c = x.causes.find((y) => /admin/.test(y.text));
  assert.match(c.text, /3× its normal|3\.1× its normal/);
  assert.match(x.advice.join(' '), /Restart admin/);
});

test('a crash is explained from the minutes before it', () => {
  const pts = day();
  const x = E.explainAt(pts, T0 + 40 * MIN, {});
  assert.ok(x.causes.length >= 2);
  assert.match(x.summary, /shop-api|admin|Claude|Chrome/);
  assert.equal(E.explainAt([], T0, {}).causes.length, 0, 'no history: nothing made up');
});

test('when nothing stands out, it says so instead of guessing', () => {
  const pts = [];
  for (let m = 0; m < 30; m += 0.5) pts.push(pt(m, m < 15 ? 30 : 8, { A: 500 + m * 2, B: 400 + m * 2, C: 300 + m * 2 }));
  const x = E.explain(pts, E.episodes(pts, { warnFreePct: 15 })[0], {});
  assert.equal(x.causes.length, 1); assert.match(x.causes[0].text, /nothing grew by 200 MB or more/i);
});

// ---------- final review ----------
const MB = 2 ** 20;
test('review: points saved before this feature (no app lists) explain nothing, instead of everything "started"', () => {
  const pts = day().map((p) => (p.t < T0 + 20 * MIN ? { t: p.t, press: p.press } : p));
  const x = E.explain(pts, E.episodes(pts, { warnFreePct: 15 })[0], {});
  assert.equal(x.causes.length, 0); assert.match(x.note, /not enough history/i);
});

test('review: a point from hours before (the Mac slept) is not compared with', () => {
  const pts = [pt(0, 40, { Chrome: 200 }), pt(1, 40, { Chrome: 200 })];
  for (let m = 480; m < 490; m += 0.5) pts.push(pt(m, 8, { Chrome: 2200 }));
  const x = E.explain(pts, E.episodes(pts, { warnFreePct: 15 })[0], {});
  assert.equal(x.causes.length, 0, 'no "Chrome grew +2 GB" across a night');
});

test('review: an app that just entered the top list is not counted as growing by its whole size', () => {
  const eight = { A: 2000, B: 1800, C: 1500, D: 1200, E: 1000, F: 900, G: 800, H: 650 };
  const pts = [];
  for (let m = 0; m < 20; m += 0.5) pts.push(pt(m, 30, eight));               // Docker 9th, ~600 MB, not stored
  for (let m = 20; m < 30; m += 0.5) pts.push(pt(m, 8, { ...eight, H: undefined, Docker: 700 }));
  pts.forEach((p) => { p.top = p.top.filter(([, v]) => v != null); });
  const x = E.explain(pts, E.episodes(pts, { warnFreePct: 15 })[0], {});
  assert.ok(!x.causes.some((c) => /Docker grew \+700/.test(c.text)), JSON.stringify(x.causes));
});

test("review: a server's memory isn't counted twice, and its group's other growth still shows", () => {
  const pts = [];
  for (let m = 0; m < 20; m += 0.5) pts.push(pt(m, 30, { 'Next.js': 50, 'Node (other)': 300 }, { api: [300, 'Node (other)'] }));
  for (let m = 20; m < 30; m += 0.5) pts.push(pt(m, 8, { 'Next.js': 1150, 'Node (other)': 900 }, { api: [300, 'Node (other)'], web: [1100, 'Next.js'] }));
  const t = E.explain(pts, E.episodes(pts, { warnFreePct: 15 })[0], {}).causes.map((c) => c.text).join(' | ');
  assert.match(t, /web started/); assert.doesNotMatch(t, /Next\.js grew/);
  assert.match(t, /Node \(other\) grew \+600 MB/, 'tsserver-like growth next to a server still counts');
});

test("review: \"× its normal\" uses step 1's rule (a small server a little over isn't unusual)", () => {
  const pts = [];
  for (let m = 0; m < 20; m += 0.5) pts.push(pt(m, 30, { X: 100 }, { tiny: [100, 'X'] }));
  for (let m = 20; m < 30; m += 0.5) pts.push(pt(m, 8, { X: 160, Chrome: 2000 }, { tiny: [160, 'X'] }));
  const x = E.explain(pts, E.episodes(pts, { warnFreePct: 15 })[0], { baseline: () => ({ p95: 100 * MB, days: 5 }) });
  assert.ok(!x.advice.some((a) => /Restart tiny/.test(a)));
});

test('review: a missing reading does not split a tight stretch, and the fallback says only what is known', () => {
  const pts = day(); pts[60].press = null;
  assert.equal(E.episodes(pts, { warnFreePct: 15 }).length, 1);
  const flat = [];
  for (let m = 0; m < 30; m += 0.5) flat.push(pt(m, m < 15 ? 30 : 8, { A: 500 }));
  assert.match(E.explain(flat, E.episodes(flat, { warnFreePct: 15 })[0], {}).causes[0].text, /Nothing grew by 200 MB or more/);
});
