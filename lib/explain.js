// Smarter, step 2: when memory got tight, and why. Pure: takes the saved history points (every 30 s: pressure, the
// biggest app groups `top` [name, MB], the running servers `srv` [key, name, MB, group]) and explains a tight stretch
// from what started or grew since 8–25 minutes before it. Rules only: when it can't tell, it says so.
const PAT = require('./patterns.js');
const MB = 2 ** 20, MIN = 60e3, TOP_N = 8;
const fmt = (mb) => (mb >= 1024 ? `${(mb / 1024).toFixed(mb >= 10240 ? 0 : 1).replace(/\.0$/, '')} GB` : `${Math.round(mb)} MB`);
const free = (p) => (p.press == null ? null : 100 - p.press);
const BROWSERS = /^(Chrome|Google Chrome|Brave|Microsoft Edge|Edge|Arc|Safari|Firefox|Chromium)\b/i;
const NO_HISTORY = 'Not enough history from just before it to say why.';

// stretches where free memory was below "tight" (2+ points, gaps of up to 3 minutes; a missing reading is skipped)
function episodes(points, { warnFreePct }) {
  const out = []; let cur = null;
  for (const p of [...points].sort((a, b) => a.t - b.t)) {
    const f = free(p);
    if (f == null) continue;
    const tight = f < warnFreePct;
    if (tight && cur && p.t - cur.to <= 3 * MIN) { cur.to = p.t; cur.n++; if (f < cur.minFree) { cur.minFree = f; cur.worst = p; } continue; }
    if (cur) { if (cur.n >= 2) out.push(cur); cur = null; }
    if (tight) cur = { from: p.t, to: p.t, n: 1, minFree: f, worst: p };
  }
  if (cur && cur.n >= 2) out.push(cur);
  return out.map(({ n, ...e }) => e);
}

const hasLists = (p) => p && Array.isArray(p.top) && Array.isArray(p.srv);
// app groups, minus what the servers in them already account for (a server is counted by its own name)
function apps(p) {
  const m = new Map(p.top.map(([n, mb]) => [n, mb]));
  for (const [, , mb, g] of p.srv) if (g && m.has(g)) m.set(g, Math.max(0, m.get(g) - mb));
  return m;
}
const none = (note) => ({ causes: [], advice: [], summary: '', note });

// ep: { from, worst } · opts.baseline(key) → step 1's baseline for a server ({ p95 bytes, days }) or null
function explain(points, ep, opts = {}) {
  const at = ep.worst;
  if (!hasLists(at)) return none(NO_HISTORY);
  // compare with a point 8–25 minutes before it started: older (the Mac slept) or missing says nothing
  const before = [...points].filter((p) => hasLists(p) && p.t <= ep.from - 8 * MIN && p.t >= ep.from - 25 * MIN).sort((a, b) => b.t - a.t)[0];
  if (!before) return none(NO_HISTORY);
  const srvB = new Map(before.srv.map((x) => [x[0], x[2]])), causes = [], advice = new Set();
  for (const [key, name, mb] of at.srv) {
    const was = srvB.get(key), d = was == null ? mb : mb - was;
    const u = opts.baseline ? PAT.unusual(opts.baseline(key), mb * MB) : null;
    const ratio = u ? String(+u.ratio.toFixed(1)).replace(/\.0$/, '') : null, note = ratio ? `, ${ratio}× its normal` : '';
    if (was == null) causes.push({ mb: d, text: `${name} started (+${fmt(mb)}${note})`, started: true });
    else if (d >= 200) causes.push({ mb: d, text: `${name} grew +${fmt(d)} (to ${fmt(mb)}${note})` });
    else if (u) causes.push({ mb: mb - u.normal / MB, text: `${name} was at ${fmt(mb)}${note}` });
    if (u) advice.add(`Restart ${name}: it was ${ratio}× its normal.`);
  }
  const appB = apps(before), appA = apps(at), full = before.top.length >= TOP_N, floor = Math.min(...before.top.map((x) => x[1]));
  for (const [name, mb] of appA) {
    // not in a full top list before: it was at most as big as the smallest one listed
    const old = appB.has(name) ? appB.get(name) : full ? Math.min(mb, floor) : 0, d = mb - old;
    if (d < 200) continue;
    causes.push({ mb: d, text: `${name} grew +${fmt(d)} (to ${fmt(mb)})` });
    if (/^Claude/.test(name) && d >= 500) advice.add('Type /compact in the biggest Claude session, or start a fresh one.');
    if (BROWSERS.test(name) && d >= 500) advice.add("Close browser tabs you aren't using.");
  }
  if (causes.some((c) => c.started)) advice.add('Start only the servers you need at a time: a work profile does it in one click.');
  causes.sort((a, b) => b.mb - a.mb);
  const top = causes.filter((c) => c.mb >= 200).slice(0, 4).map(({ mb, text }) => ({ mb, text }));
  if (!top.length) return { causes: [{ mb: 0, text: 'Nothing grew by 200 MB or more in the minutes before it.' }], advice: [], summary: '' };
  return { causes: top, advice: [...advice], summary: top.slice(0, 2).map((c) => c.text).join('; ') };
}

// a crash at time t: explained against before memory got tight (the start of the tight stretch it fell in), or the
// minutes before it when memory wasn't tight
function explainAt(points, t, opts = {}) {
  const sorted = [...(points || [])].sort((a, b) => a.t - b.t), at = [...sorted].reverse().find((p) => p.t <= t);
  if (!at) return none(NO_HISTORY);
  const ep = episodes(sorted.filter((p) => p.t <= t + 3 * MIN), { warnFreePct: opts.warnFreePct ?? 15 }).find((e) => e.from <= t && t <= e.to + 3 * MIN);
  return explain(sorted, { from: ep ? ep.from : t, to: t, worst: at }, opts);
}

module.exports = { episodes, explain, explainAt };
