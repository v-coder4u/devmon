// Smarter, step 2: when memory got tight, and why. Pure: takes the saved history points (every 30 s: pressure, the
// top apps by memory, the running servers) and explains a tight stretch from what started or grew since ~10 minutes
// before it. Rules only, no guessing: when nothing stands out, it says so.
const MB = 2 ** 20;
const fmt = (mb) => (mb >= 1024 ? `${(mb / 1024).toFixed(mb >= 10240 ? 0 : 1).replace(/\.0$/, '')} GB` : `${Math.round(mb)} MB`);
const free = (p) => (p.press == null ? null : 100 - p.press);
const BROWSERS = /^(Chrome|Google Chrome|Brave|Microsoft Edge|Edge|Arc|Safari|Firefox|Chromium)\b/i;

// stretches where free memory was below "tight" (2+ points, gaps of up to 3 minutes inside one)
function episodes(points, { warnFreePct }) {
  const out = []; let cur = null;
  for (const p of [...points].sort((a, b) => a.t - b.t)) {
    const f = free(p), tight = f != null && f < warnFreePct;
    if (tight && cur && p.t - cur.to <= 3 * 60e3) { cur.to = p.t; cur.n++; if (f < cur.minFree) { cur.minFree = f; cur.worst = p; } continue; }
    if (cur) { if (cur.n >= 2) out.push(cur); cur = null; }
    if (tight) cur = { from: p.t, to: p.t, n: 1, minFree: f, worst: p };
  }
  if (cur && cur.n >= 2) out.push(cur);
  return out.map(({ n, ...e }) => e);
}

const asMap = (list) => new Map((list || []).map(([n, mb]) => [n, mb]));
// ep: { from, worst } · opts.normal: { server name: its usual memory in bytes } (from step 1)
function explain(points, ep, opts = {}) {
  const sorted = [...points].sort((a, b) => a.t - b.t);
  const before = [...sorted].reverse().find((p) => p.t <= ep.from - 10 * 60e3) || sorted[0];
  const at = ep.worst;
  if (!before || !at) return { causes: [], advice: [], summary: '' };
  const srvB = asMap(before.srv), srvA = asMap(at.srv), topB = asMap(before.top), topA = asMap(at.top);
  const serverGroups = new Set([...(at.srv || []), ...(before.srv || [])].map((x) => x[2]).filter(Boolean)); // counted by server instead
  const causes = [], advice = new Set(), normal = opts.normal || {};
  for (const [name, mb] of srvA) {
    const was = srvB.get(name), d = was == null ? mb : mb - was;
    const usual = normal[name] ? normal[name] / MB : null, ratio = usual && mb > usual * 1.5 ? +(mb / usual).toFixed(1) : null;
    const note = ratio ? `, ${String(ratio).replace(/\.0$/, '')}× its normal` : '';
    if (was == null) causes.push({ mb: d, text: `${name} started (+${fmt(mb)}${note})`, started: name, ratio });
    else if (d >= 200) causes.push({ mb: d, text: `${name} grew +${fmt(d)} (to ${fmt(mb)}${note})`, ratio });
    else if (ratio) causes.push({ mb: mb - usual, text: `${name} was at ${fmt(mb)}${note}`, ratio });
    if (ratio) advice.add(`Restart ${name}: it was ${String(ratio).replace(/\.0$/, '')}× its normal.`);
  }
  for (const [name, mb] of topA) {
    if (serverGroups.has(name)) continue;
    const d = mb - (topB.get(name) || 0);
    if (d < 200) continue;
    causes.push({ mb: d, text: `${name} grew +${fmt(d)} (to ${fmt(mb)})` });
    if (/^Claude/.test(name) && d >= 500) advice.add('Type /compact in the biggest Claude session, or start a fresh one.');
    if (BROWSERS.test(name) && d >= 500) advice.add("Close browser tabs you aren't using.");
  }
  if (causes.some((c) => c.started)) advice.add('Start only the servers you need at a time: a work profile does it in one click.');
  causes.sort((a, b) => b.mb - a.mb);
  const top = causes.filter((c) => c.mb >= 200).slice(0, 4).map(({ mb, text }) => ({ mb, text }));
  const list = top.length ? top : [{ mb: 0, text: 'Nothing stands out: many things grew a little at once.' }];
  return { causes: list, advice: [...advice], summary: top.slice(0, 2).map((c) => c.text).join('; ') };
}

// a crash at time t: explained against before memory got tight (the start of the tight stretch it fell in), or the
// ten minutes before it when memory wasn't tight
function explainAt(points, t, opts = {}) {
  const sorted = [...(points || [])].sort((a, b) => a.t - b.t), at = [...sorted].reverse().find((p) => p.t <= t);
  if (!at) return { causes: [], advice: [], summary: '' };
  const ep = episodes(sorted.filter((p) => p.t <= t + 3 * 60e3), { warnFreePct: opts.warnFreePct ?? 15 }).find((e) => e.from <= t && t <= e.to + 3 * 60e3);
  return explain(sorted, { from: ep ? ep.from : t, to: t, worst: at }, opts);
}

module.exports = { episodes, explain, explainAt };
